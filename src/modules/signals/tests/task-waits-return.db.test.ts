// День возврата отложенной заявки: кому уведомление, а когда заявке нужен человек.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { withOrg } from '../../../db/pool.ts';
import { runPushFor, type Sender } from '../../push/index.ts';
import { Kit } from './kit.ts';
import { runWaits } from '../../tasks/index.ts';

let k: Kit;
const zone = 'Asia/Yekaterinburg';
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(Date.now() + n * 86_400_000));
/** Местное время через n дней: Екатеринбург, +05:00 без перехода. */
const at = (n: number, time: string) => new Date(`${day(n)}T${time}:00+05:00`);

async function put(who = 'worker', n = 2): Promise<string> {
  const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Кран', address: { text: 'ул. Пробная, 1' } })).body;
  await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids[who] });
  expect((await k.call(who, 'POST', `/tasks/${id}/wait`, { reason: 'resident', until: day(n) })).status).toBe(200);
  return id;
}
/** Сколько ожиданий кончилось у нашей организации: проход идёт по всем, а база у проверок общая. */
const left = async () => Number((await k.sql('select count(*) as n from core.task_waits where org_id = $1 and ended_at is null', [k.orgId])).rows[0].n);
async function sweep(when: Date): Promise<number> {
  const was = await left();
  await runWaits(k.t.appPool, when);
  return was - (await left());
}
async function pushes(): Promise<string[]> {
  const out: string[] = [];
  const sender: Sender = { send: async (m) => { out.push(`${m.token.split('-token-')[0]!.split('.')[1]!}:${m.data.type}:${m.data.taskId}`); return { ok: true }; } };
  await runPushFor(k.t.appPool, k.orgId, sender, { warn: () => undefined });
  return out.filter((x) => x.includes(':wait_over'));
}

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест день возврата');
  k.ids.other = (await k.call('admin', 'POST', '/services', { title: 'Соседняя служба', deliveryMode: 'manual' })).body.id;
  for (const n of ['worker', 'sick', 'left', 'off']) await k.person(n, ['worker'], 'worker');
  await k.person('chief', ['chief'], 'chief');
  await k.person('duty', ['dispatcher']);
  await pushes();
}, 60_000);
afterAll(async () => k?.close());

describe.skipIf(!url)('день возврата', () => {
  it('до утра ждёт; утром кончается один раз с двух серверов, исполнителю одно уведомление, версия прежняя', async () => {
    const id = await put();
    const was = await k.task(id);
    await pushes();
    expect(await sweep(at(1, '12:00'))).toBe(0);
    expect(await sweep(at(2, '07:59'))).toBe(0);
    expect(await sweep(at(2, '22:00'))).toBe(0);
    await Promise.all([1, 2, 3, 4].map(() => runWaits(k.t.appPool, at(2, '08:00'))));
    expect((await k.sql(`select 1 from audit.journal where object_id = $1 and action = 'tasks.wait_ended'`, [id])).rowCount).toBe(1);
    expect(await k.task(id)).toMatchObject({ wait: null, needsAttention: false, version: was.version, dueAt: was.dueAt, status: 'assigned' });
    expect(await pushes()).toEqual([`worker:wait_over:${id}`]);
    expect((await k.call('chief', 'GET', `/tasks/${id}/history`)).body.items.at(-1)).toMatchObject({ action: 'wait_ended', reason: 'expired', actorName: null });
  });

  it('ядро простояло день возврата — следующим утром', async () => {
    const id = await put();
    expect(await sweep(at(4, '09:00'))).toBe(1);
    expect((await k.task(id)).wait).toBeNull();
    await pushes();
  });

  it('болеет, отключён, ушёл из службы: уведомление руководителю, заявка просит человека; отдали другому — пометка снята', async () => {
    const tasks = [await put('sick'), await put('left'), await put('off')];
    await k.absent('sick');
    await k.sql('update core.service_members set service_id = $2 where person_id = $1', [k.ids.left, k.ids.other]);
    await k.sql('update core.people set active = false where id = $1', [k.ids.off]);
    expect(await sweep(at(2, '08:30'))).toBe(3);
    expect((await pushes()).sort()).toEqual(tasks.map((id) => `chief:wait_over_away:${id}`).sort());
    for (const id of tasks) expect(await k.task(id)).toMatchObject({ wait: null, needsAttention: true, attentionReason: 'wait_over', assigneeId: expect.any(String) });
    await k.call('chief', 'POST', `/tasks/${tasks[0]}/assign`, { assigneeId: k.ids.worker });
    expect(await k.task(tasks[0]!)).toMatchObject({ needsAttention: false, attentionReason: null, assigneeId: k.ids.worker });
  });

  it('вернулся сам и начал — пометка снята; другую причину ожидание не затирает', async () => {
    await k.back('sick');
    const [a, b] = [await put('sick'), await put('sick')];
    await k.absent('sick');
    await k.sql(`update core.tasks set needs_attention = true, attention_reason = 'call_mismatch' where id = $1`, [b]);
    await runWaits(k.t.appPool, at(2, '08:30'));
    expect((await k.task(b)).attentionReason).toBe('call_mismatch');
    await k.back('sick');
    await k.call('sick', 'POST', `/tasks/${a}/start`, {});
    await k.call('sick', 'POST', `/tasks/${b}/start`, {});
    expect(await k.task(a)).toMatchObject({ needsAttention: false, status: 'in_progress' });
    expect((await k.task(b)).attentionReason).toBe('call_mismatch');
  });
});

describe.skipIf(!url)('день возврата: страховка и чужие руки', () => {
  it('страховка: закрыли в обход или началась авария — ожидание не остаётся', async () => {
    const [a, b] = [await put(), await put()];
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [a]);
    await k.call('worker', 'POST', `/tasks/${b}/notes`, { text: 'Пахнет газом' });
    await k.sql(`update core.task_waits set ended_at = null, ended_by = null, end_reason = null where task_id = $1`, [b]);
    expect(await sweep(new Date())).toBe(2);
    const how = async (id: string) => (await k.sql('select end_reason as how from core.task_waits where task_id = $1', [id])).rows[0].how;
    expect([await how(a), await how(b)]).toEqual(['done', 'danger']);
  });

  it('много обращений по дому: отложенная заявка этого дома тоже больше не ждёт', async () => {
    const home = await k.home('ул. Общая, 5');
    const id = await home.call('Нет тепла');
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    expect((await k.call('worker', 'POST', `/tasks/${id}/wait`, { reason: 'shutdown', until: day(2) })).status).toBe(200);
    const { emergencyThreshold } = (await k.call('admin', 'GET', '/settings')).body;
    for (let n = 1; n < emergencyThreshold; n++) await home.call('Нет тепла');
    expect(await k.task(id)).toMatchObject({ emergency: true, wait: null });
  });

  it('человек занял заявку — проход её не ждёт', async () => {
    const id = await put();
    await withOrg(k.t.appPool, k.orgId, async (db) => {
      await db.query('select 1 from core.tasks where id = $1 for no key update', [id]);
      expect(await sweep(at(2, '08:00'))).toBe(0);
    });
    expect(await sweep(at(2, '08:01'))).toBe(1);
  });
});
