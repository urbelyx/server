// Ожидание заявки: кто откладывает, что его кончает и что остаётся прежним (план Б4, договор 0.51.0).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { withOrg } from '../../../db/pool.ts';
import { Kit } from '../../signals/tests/kit.ts';
import { workersOf } from '../repo/candidates.ts';
import { taskBriefs } from '../index.ts';

let k: Kit;
let wt3 = '';
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yekaterinburg' }).format(new Date(Date.now() + n * 86_400_000));
const wait = (who: string, id: string, body: object = {}) => k.call(who, 'POST', `/tasks/${id}/wait`, { reason: 'material', until: day(3), ...body });
const waits = async (id: string) => (await k.sql('select reason, end_reason as how, ended_by as by from core.task_waits where task_id = $1 order by set_at, ended_at nulls last', [id])).rows;

async function given(who = 'worker'): Promise<string> {
  const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: wt3, title: 'Кран', address: { text: 'ул. Пробная, 1' } })).body;
  expect((await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids[who] })).status).toBe(200);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест ожидание');
  wt3 = k.ids.wt2!;
  k.ids.other = (await k.call('admin', 'POST', '/services', { title: 'Соседняя служба', deliveryMode: 'manual' })).body.id;
  await k.person('worker', ['worker'], 'worker');
  await k.person('second', ['worker'], 'worker');
  await k.person('master', ['master'], 'master');
  await k.person('chief', ['chief'], 'chief');
  await k.person('foreign', ['master'], 'master', k.ids.other);
  await k.person('duty', ['dispatcher']);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('отложить', () => {
  it('исполнитель свою: статус и срок прежние, просрочка видна, версия растёт', async () => {
    const id = await given();
    await k.sql(`update core.tasks set due_at = now() - interval '1 hour' where id = $1`, [id]);
    const was = await k.task(id);
    const r = await wait('worker', id, { note: '  насос ', expectedVersion: was.version });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'assigned', dueAt: was.dueAt, version: was.version + 1,
      wait: { reason: 'material', until: day(3), note: 'насос', by: { id: k.ids.worker, name: 'Тест worker' } } });
    const list = async (q: string) => (await k.call('chief', 'GET', `/tasks?limit=200&${q}`)).body.items.map((x: { id: string }) => x.id);
    expect(await list('waiting=true')).toEqual([id]);
    expect(await list('waiting=false')).not.toContain(id);
    expect(await list('overdue=true')).toContain(id);
    expect((await k.call('chief', 'GET', '/tasks/counts')).body).toMatchObject({ waiting: 1, overdue: 1 });
    const [h] = (await k.call('chief', 'GET', `/tasks/${id}/history`)).body.items.slice(-1);
    expect(h).toMatchObject({ action: 'wait', reason: 'material', waitUntil: day(3), actorName: 'Тест worker', toStatus: null });
    expect(JSON.stringify((await k.sql(`select details from audit.journal where object_id = $1`, [id])).rows)).not.toContain('насос');
    await k.call('worker', 'DELETE', `/tasks/${id}/wait`);
  });

  it('мастер и начальник — в своей службе; диспетчер, чужой мастер и другой работник — нет', async () => {
    const id = await given();
    expect((await wait('duty', id)).status).toBe(403);
    expect((await wait('foreign', id)).status).toBe(404);
    expect((await wait('second', id)).status).toBe(404);
    expect((await wait('master', id)).status).toBe(200);
    expect((await wait('chief', id, { until: day(4) })).status).toBe(200);
    expect((await k.call('duty', 'DELETE', `/tasks/${id}/wait`)).status).toBe(403);
    expect((await k.call('master', 'DELETE', `/tasks/${id}/wait`)).body.wait).toBeNull();
  });

  it('день: не сегодня, дальше 30 дней — только начальник, дальше года — никто; причина только из списка', async () => {
    const id = await given();
    expect((await wait('worker', id, { until: day(0) })).status).toBe(400);
    expect((await wait('worker', id, { until: day(1) })).status).toBe(200);
    expect((await wait('worker', id, { until: day(30) })).status).toBe(200);
    expect(await wait('worker', id, { until: day(31) })).toMatchObject({ status: 403, body: { code: 'wait_too_long' } });
    expect((await wait('master', id, { until: day(31) })).status).toBe(403);
    expect((await wait('chief', id, { until: day(60) })).status).toBe(200);
    expect((await wait('chief', id, { until: day(400) })).status).toBe(400);
    expect((await wait('worker', id, { until: '2027-02-31' })).status).toBe(400);
    expect((await wait('worker', id, { reason: 'лень' })).status).toBe(400);
  });
});

describe.skipIf(!url)('продлить и отказать', () => {
  it('продление хранит прежнюю запись, начало ожидания не меняется; то же самое второй раз — ничего', async () => {
    const id = await given();
    const first = (await wait('worker', id)).body;
    const same = (await wait('worker', id)).body;
    expect(same.version).toBe(first.version);
    const next = (await wait('master', id, { until: day(7), reason: 'contractor' })).body;
    expect(next.wait).toMatchObject({ reason: 'contractor', until: day(7), since: first.wait.since, by: { id: k.ids.master } });
    expect(await waits(id)).toEqual([{ reason: 'material', how: 'extended', by: k.ids.master }, { reason: 'contractor', how: null, by: null }]);
  });

  it('чужая правка, новая, сданная и старая заявка — отказ', async () => {
    const id = await given();
    expect((await wait('worker', id, { expectedVersion: 1 })).body.code).toBe('stale_version');
    const fresh = (await k.call('duty', 'POST', '/tasks', { workTypeId: wt3, title: 'Кран', address: { text: 'ул. Пробная, 2' } })).body.id;
    expect(await wait('chief', fresh)).toMatchObject({ status: 409, body: { code: 'bad_status' } });
    await k.call('worker', 'POST', `/tasks/${id}/complete`, { note: 'сделал' });
    expect((await wait('worker', id)).body.code).toBe('bad_status');
    const old = await given();
    await k.sql('update core.tasks set quiet = true where id = $1', [old]);
    expect((await wait('chief', old)).body.code).toBe('quiet_task');
  });
});

const ended = async (id: string, how: string, by: string | null) => {
  expect((await k.task(id)).wait).toBeNull();
  expect((await waits(id)).at(-1)).toMatchObject({ how, by: by && k.ids[by] });
};

describe.skipIf(!url)('чем кончается', () => {
  it('«Продолжить», начало, сдача, отмена, закрытие без выезда', async () => {
    const a = await given();
    await wait('worker', a);
    const v = (await k.task(a)).version;
    expect((await k.call('worker', 'DELETE', `/tasks/${a}/wait?expectedVersion=${v - 1}`)).body.code).toBe('stale_version');
    expect((await k.call('worker', 'DELETE', `/tasks/${a}/wait?expectedVersion=${v}`)).body).toMatchObject({ wait: null, version: v + 1 });
    await ended(a, 'returned', 'worker');
    expect((await k.call('worker', 'DELETE', `/tasks/${a}/wait`)).body.version).toBe(v + 1);
    await wait('worker', a);
    await k.call('worker', 'POST', `/tasks/${a}/start`, {});
    await ended(a, 'returned', 'worker');
    await wait('worker', a);
    expect((await k.task(a)).status).toBe('in_progress');
    await k.call('worker', 'POST', `/tasks/${a}/complete`, { note: 'готово' });
    await ended(a, 'done', 'worker');
    const b = await given();
    await wait('worker', b);
    await k.call('duty', 'POST', `/tasks/${b}/cancel`, { reason: 'Дубль' });
    await ended(b, 'cancelled', 'duty');
    const c = await given();
    await wait('worker', c);
    await k.call('duty', 'POST', `/tasks/${c}/resolve`, { kind: 'solved_by_phone', note: 'Решили по телефону' });
    await ended(c, 'done', 'duty');
  });

  it('другой исполнитель и другая служба — за ними не тянется; тому же человеку — ждёт дальше', async () => {
    const id = await given();
    await wait('worker', id);
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    expect((await k.task(id)).wait).not.toBeNull();
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.second });
    await ended(id, 'moved', 'chief');
    await wait('second', id);
    expect((await k.call('duty', 'POST', `/tasks/${id}/transfer`, { serviceId: k.ids.other, reason: 'Их работа' })).status).toBe(200);
    await ended(id, 'moved', 'duty');
  });
});

describe.skipIf(!url)('опасность', () => {
  it('назвали опасность: ожидание кончается само, при идущей аварии отложить нельзя', async () => {
    const id = await given();
    await wait('worker', id);
    await k.call('worker', 'POST', `/tasks/${id}/notes`, { text: 'Пахнет газом на кухне' });
    await ended(id, 'danger', null);
    expect((await wait('worker', id)).body.code).toBe('emergency_active');
    expect((await k.call('chief', 'GET', `/tasks/${id}/history`)).body.items).toContainEqual(expect.objectContaining({ action: 'wait_ended', reason: 'danger', actorName: null }));
  });

  it('опасность в самой причине: заявка не откладывается, слова сохранены, авария идёт', async () => {
    const id = await given();
    const r = await wait('worker', id, { note: 'пахнет газом, жду слесаря' });
    expect(r).toMatchObject({ status: 200, body: { wait: null, emergency: true } });
    expect((await k.call('chief', 'GET', `/tasks/${id}/notes`)).body.items[0].text).toBe('пахнет газом, жду слесаря');
    expect(await waits(id)).toEqual([]);
  });
});

describe.skipIf(!url)('загрузка, житель, изоляция, гонки', () => {
  it('отложенная не считается текущей работой, но просрочка видна', async () => {
    const person = await k.person('loaded', ['worker'], 'worker');
    const id = await given('loaded');
    await given('loaded');
    await k.sql(`update core.tasks set due_at = now() - interval '1 hour' where id = $1`, [id]);
    const load = async () => (await withOrg(k.t.appPool, k.orgId, (db) => workersOf(db, k.ids.svc!, new Date()))).find((w) => w.id === person)!.load;
    const row = async () => (await k.call('chief', 'GET', `/tasks/workload?serviceId=${k.ids.svc}`)).body.items.find((x: { personId: string }) => x.personId === person);
    const full = await load();
    expect(await row()).toMatchObject({ open: 2, waiting: 0, overdue: 1 });
    await wait('chief', id);
    expect(await load()).toBe(full / 2);
    expect(await row()).toMatchObject({ open: 1, waiting: 1, overdue: 1 });
  });

  it('жителю — причина без дня; чужой организации строки не видны', async () => {
    const id = await given();
    await wait('worker', id);
    expect((await withOrg(k.t.appPool, k.orgId, (db) => taskBriefs(db, [id])))[0]).toMatchObject({ waitReason: 'material' });
    const alien = await withOrg(k.t.appPool, '00000000-0000-4000-8000-000000000001', (db) => db.query('select 1 from core.task_waits'));
    expect(alien.rowCount).toBe(0);
  });

  it('двое откладывают и один закрывает одновременно: одно действующее или ни одного у законченной', async () => {
    for (let n = 0; n < 8; n++) {
      const id = await given();
      await Promise.all([wait('worker', id), wait('master', id, { until: day(5) }), k.call('worker', 'POST', `/tasks/${id}/complete`, { note: 'готово' }), wait('chief', id, { until: day(6) })]);
      const active = (await waits(id)).filter((w) => w.how === null).length;
      expect([(await k.task(id)).status, active]).toEqual(['done', 0]);
    }
  });
});
