// Карточка сигнала: кто принял, кто делает, когда начал и что было последним. Показ ничего не решает: вызовы идут как шли. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other = '';
let wtOther = '';
let houses = 0;

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест кто делает');
  other = (await k.call('admin', 'POST', '/services', { title: 'Электрослужба', deliveryMode: 'manual' })).body.id;
  wtOther = (await k.call('admin', 'POST', '/work-types', { code: 'el1', title: 'Электрика', dueMinutes: 120, serviceId: other })).body.id;
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.person('second', ['worker'], 'worker');
  await k.person('chiefb', ['chief'], 'chief', other);
  await k.person('workerb', ['worker'], 'worker', other);
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const home = () => k.home(`ул. Выдуманная, ${++houses + 100}`);
const works = async (taskId: string, who = 'duty') => (await k.card(taskId, who)).works;
const ok = async (who: string, path: string, body?: object) => {
  const res = await k.call(who, 'POST', path, body);
  expect([path, res.status < 300, res.body?.code]).toEqual([path, true, undefined]);
};

describe.skipIf(!url)('работы на карточке сигнала', () => {
  it('никто не назначен → назначен → начал → сдал; смена исполнителя убирает прежнее начало', async () => {
    const id = await (await home()).call('Пахнет газом');
    await k.run();
    expect(await works(id)).toEqual([{ taskId: id, taskNumber: expect.any(Number), serviceId: k.ids.svc, serviceName: 'ЖЭУ сигналы', status: 'new',
      assigned: false, assignee: null, away: false, startedAt: null, lastActionAt: null }]);
    await ok('duty', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    const [given] = await works(id);
    expect(given).toMatchObject({ status: 'assigned', assigned: true, assignee: { id: k.ids.worker, name: 'Тест worker' }, startedAt: null });
    expect(given.lastActionAt).not.toBeNull();
    await ok('worker', `/tasks/${id}/start`);
    const [begun] = await works(id);
    expect(begun.status).toBe('in_progress');
    expect(Date.parse(begun.startedAt)).toBeGreaterThanOrEqual(Date.parse(given.lastActionAt));
    await ok('duty', `/tasks/${id}/assign`, { assigneeId: k.ids.second });
    expect((await works(id))[0]).toMatchObject({ status: 'assigned', assignee: { id: k.ids.second }, startedAt: null });
    await ok('second', `/tasks/${id}/start`);
    await ok('second', `/tasks/${id}/complete`, { resultNote: 'Перекрыли кран' });
    expect((await works(id))[0]).toMatchObject({ status: 'done', assignee: { id: k.ids.second }, startedAt: expect.any(String) });
    await k.end(id);
    expect(await works(id)).toEqual([]);
  });

  it('действие программы — не запись человека', async () => {
    const id = await (await home()).call('Пахнет газом');
    await k.run();
    await k.sql(`insert into audit.journal (org_id, actor_id, action, object_type, object_id, details) values ($1, null, 'tasks.edit', 'task', $2, '{}')`, [k.orgId, id]);
    expect((await works(id))[0].lastActionAt).toBeNull();
    await ok('duty', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    const at = (await works(id))[0].lastActionAt;
    await k.sql(`insert into audit.journal (org_id, actor_id, action, object_type, object_id, details) values ($1, null, 'tasks.assign', 'task', $2, '{}')`, [k.orgId, id]);
    expect((await works(id))[0].lastActionAt).toBe(at);
  });
});

describe.skipIf(!url)('исполнителя сейчас нет', () => {
  const HOUR = 3600 * 1000;
  const absent = async (key: string, from: number, to: number) => (await k.call('admin', 'POST', '/absences', { personId: k.ids[key], kind: 'sick',
    startsAt: new Date(Date.now() + from * HOUR).toISOString(), endsAt: new Date(Date.now() + to * HOUR).toISOString() })).body.id as string;

  it('заболел после начала работы: видно всем, причину не сообщаем никому', async () => {
    const id = await (await home()).call('Пахнет газом');
    await k.run();
    await ok('duty', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await ok('worker', `/tasks/${id}/start`);
    const later = await absent('worker', 24, 48);
    expect((await works(id))[0]).toMatchObject({ status: 'in_progress', away: false });
    const now = await absent('worker', -1, 5);
    const [w] = await works(id);
    expect(w).toMatchObject({ status: 'in_progress', away: true, assignee: { name: 'Тест worker' } });
    expect(JSON.stringify(w)).not.toContain('sick');
    await k.call('admin', 'DELETE', `/absences/${now}`);
    expect((await works(id))[0].away).toBe(false);
    await k.call('admin', 'DELETE', `/absences/${later}`);
    await k.end(id);
  });

  it('«не на связи» и отключён — тоже; сданная работа его уже не ждёт', async () => {
    const id = await (await home()).call('Пахнет газом');
    await k.run();
    await ok('duty', `/tasks/${id}/assign`, { assigneeId: k.ids.second });
    const mark = (set: string) => k.sql(`update core.people set ${set} where id = $1`, [k.ids.second]);
    await mark(`availability = 'offline'`);
    expect((await works(id))[0]).toMatchObject({ status: 'assigned', away: true });
    await mark(`availability = 'available', active = false`);
    expect((await works(id))[0].away).toBe(true);
    await mark('active = true');
    await ok('second', `/tasks/${id}/start`);
    await ok('second', `/tasks/${id}/complete`, { resultNote: 'Перекрыли кран' });
    await mark(`availability = 'offline'`);
    expect((await works(id))[0]).toMatchObject({ status: 'done', away: false });
    await mark(`availability = 'available'`);
    await k.end(id);
  });
});

describe.skipIf(!url)('какие заявки в списке и чьи имена видны', () => {
  it('две службы в одной аварии: обе заявки в списке; начальник видит имя только в своей службе', async () => {
    const h = await home();
    const a = await h.call('Пахнет газом');
    const b = await h.call('Искрит щиток', k.ids.wt!);
    await k.sql(`update core.tasks set service_id = $2, work_type_id = $3 where id = $1`, [b, other, wtOther]);
    const group = (await k.sql('select gen_random_uuid() as id')).rows[0].id;
    await k.sql('update core.tasks set emergency_group = $2 where id = any($1::uuid[])', [[a, b], group]);
    await k.run();
    await ok('chief', `/tasks/${a}/assign`, { assigneeId: k.ids.worker });
    await ok('chiefb', `/tasks/${b}/assign`, { assigneeId: k.ids.workerb });
    const of = (list: { taskId: string }[], id: string) => list.find((w) => w.taskId === id);
    const all = await works(a);
    expect(all).toHaveLength(2);
    expect(of(all, b)).toMatchObject({ serviceName: 'Электрослужба', assignee: { name: 'Тест workerb' } });
    await k.sql(`update core.people set availability = 'offline' where id = $1`, [k.ids.workerb]);
    const mine = await works(a, 'chief');
    expect(of(mine, a)).toMatchObject({ assigned: true, assignee: { name: 'Тест worker' } });
    expect(of(mine, b)).toMatchObject({ assigned: true, assignee: null, away: true, status: 'assigned' });
    await k.sql(`update core.people set availability = 'available' where id = $1`, [k.ids.workerb]);
  });

  it('заявка, присоединённая молча, видна; снятая со своей опасности — нет', async () => {
    const h = await home();
    const a = await h.call('Пахнет газом');
    await k.run();
    const quiet = await h.call('Холодные батареи');
    const own = await h.call('Искрит щиток');
    const group = (await k.sql('select gen_random_uuid() as id')).rows[0].id;
    await k.sql('update core.tasks set emergency_group = $2 where id = any($1::uuid[])', [[a, quiet, own], group]);
    await k.run();
    const ids = async () => (await works(a)).map((w: { taskId: string }) => w.taskId);
    expect(await ids()).toEqual([a, quiet, own]);
    await k.end(own, 'resolve', { kinds: (await k.dangers(own)).map((d: { kind: string }) => d.kind) });
    expect(await ids()).toEqual([a, quiet]);
  });

  it('«Срок прошёл»: одна заявка; приёмка и прочее — без списка', async () => {
    const id = await k.phoneCall('Скрипит дверь', k.ids.wt2!);
    await ok('duty', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await k.sql(`update core.organizations set signals_since = now() - interval '1 day' where id = $1`, [k.orgId]);
    await k.sql(`update core.tasks set due_at = now() - interval '1 minute' where id = $1`, [id]);
    await k.run();
    const list = async () => (await k.call('duty', 'GET', `/signals?scope=all&taskId=${id}`)).body.items;
    expect((await list()).map((s: { kind: string; works: object[] }) => [s.kind, s.works.length])).toEqual([['overdue', 1]]);
    await ok('worker', `/tasks/${id}/start`);
    await ok('worker', `/tasks/${id}/complete`, { resultNote: 'Смазал' });
    await k.run();
    expect((await list()).map((s: { kind: string; works: object[] }) => [s.kind, s.works.length])).toEqual([['review', 0]]);
  });
});
