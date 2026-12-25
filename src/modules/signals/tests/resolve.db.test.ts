// «Авария устранена»: сигнал заканчивает человек, а до этого работу по заявке не принять. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест авария устранена');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

let houses = 200;
const house = async () =>
  (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }])).rows[0].id as string;
const call = async (text: string, houseId?: string) => k.phoneCall(text, k.ids.wt!, houseId ?? (await house()));
const post = async (who: string, path: string, body: object = {}) => {
  const res = await k.call(who, 'POST', path, body);
  expect([path, res.status, res.body.code]).toEqual([path, 200, undefined]);
  return res.body;
};
const work = async (id: string) => {
  await post('chief', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
  await post('worker', `/tasks/${id}/complete`);
};
const refused = async (id: string) => {
  const res = await k.call('chief', 'POST', `/tasks/${id}/confirm`, {});
  return [res.status, res.body.code];
};
const about = async (id: string, min = 0) => {
  await k.run(min);
  return k.sent.filter((s) => s.data.taskId === id && s.data.signalKind === 'emergency').length;
};
const signal = async (id: string) => k.signal('emergency', id);
const finish = (id: string, how: 'resolve' | 'dismiss' = 'resolve', body: Record<string, unknown> = {}) => k.end(id, how, body);
const card = (id: string) => k.card(id);

describe.skipIf(!url)('приёмка и авария', () => {
  it('сигнал ещё не открыт проходом, открыт, принят — работу не принять; устранили — можно, в истории видно кто', async () => {
    const id = await call('Пахнет газом');
    await work(id);
    expect(await refused(id)).toEqual([409, 'emergency_active']);
    await k.run();
    expect(await refused(id)).toEqual([409, 'emergency_active']);
    await post('duty', `/signals/${(await signal(id)).id}/accept`);
    expect(await refused(id)).toEqual([409, 'emergency_active']);
    expect((await finish(id)).body).toMatchObject({ state: 'ended' });
    expect((await signal(id)).end_reason).toBe('resolved');
    expect(await about(id, 30)).toBe(0);
    expect(await post('chief', `/tasks/${id}/confirm`)).toMatchObject({ status: 'closed', hazard: 'gas' });
    const history = (await k.call('duty', 'GET', `/tasks/${id}/history`)).body.items as { action: string; actorId: string }[];
    expect(history.find((h) => h.action === 'emergency_resolved')?.actorId).toBe(k.ids.duty);
  });

  it('запись из загруженной истории, по которой сигнала не будет, приёмку не держит; «не авария» — тоже', async () => {
    const late = await k.phoneCall('Пахнет газом', k.ids.wt!, null, 'transferred', 3 * 86_400_000, true);
    await work(late);
    await k.run();
    await post('chief', `/tasks/${late}/confirm`);
    const no = await call('Пахнет газом');
    await work(no);
    await k.run();
    expect((await finish(no, 'dismiss')).status).toBe(200);
    await post('chief', `/tasks/${no}/confirm`);
  });

  it('заканчивает тот же, кто подтверждает: исполнитель не может', async () => {
    const id = await call('Пахнет газом');
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await k.run();
    expect((await k.end(id, 'resolve', {}, 'worker')).status).toBe(403);
    expect((await signal(id)).ended_at).toBeNull();
    await finish(id);
  });
});

describe.skipIf(!url)('после «Авария устранена»', () => {
  it('ремонт идёт дальше, срок следит как обычно; новая опасность — новый сигнал', async () => {
    const id = await call('Прорвало трубу, хлещет кипяток');
    await k.run();
    const first = (await signal(id)).id;
    await finish(id);
    expect(await about(id)).toBe(0);
    await k.run(150);
    expect(k.sent.some((s) => s.data.taskId === id && s.data.signalKind === 'overdue')).toBe(true);
    await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Прорвало трубу, хлещет кипяток. Пахнет газом' });
    expect(await about(id)).toBeGreaterThan(0);
    expect((await signal(id)).id).not.toBe(first);
    await finish(id);
  });

  it('карточка сигнала устарела: назвали новую опасность — ни устранить, ни снять вслепую', async () => {
    const id = await call('Прорвало трубу, хлещет кипяток');
    await k.run();
    const seen = (await card(id)).dangersVersion as string;
    expect(seen).toBeTruthy();
    await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Прорвало трубу, хлещет кипяток. Пахнет газом' });
    for (const how of ['resolve', 'dismiss'] as const) expect((await finish(id, how, { dangersVersion: seen })).body.code).toBe('new_danger');
    expect((await signal(id)).ended_at).toBeNull();
    expect((await finish(id)).status).toBe(200);
  });

  it('группа обращений: заканчивается вся; новое обращение по дому — новая авария', async () => {
    const at = await house();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await call('Батареи холодные', at));
    await k.run();
    await work(ids[1]!);
    expect(await refused(ids[1]!)).toEqual([409, 'emergency_active']);
    expect((await card(ids[0]!)).dangers.map((d: { kind: string }) => d.kind)).toEqual(['requests']);
    expect((await finish(ids[0]!)).status).toBe(200);
    await post('chief', `/tasks/${ids[1]}/confirm`);
    expect((await k.run()).filter((x) => x.endsWith(':emergency'))).toEqual([]);
    await call('Батареи снова холодные', at);
    expect((await k.run()).filter((x) => x === 'duty:emergency')).toHaveLength(1);
  });
});
