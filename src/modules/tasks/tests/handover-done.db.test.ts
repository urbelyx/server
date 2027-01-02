// Передача после прямой передачи диспетчера и передача уже сданной работы (утро после ночной аварии). Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runSignalsFor } from '../../signals/index.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const sweep = () => runSignalsFor(t.appPool, orgId, { send: async () => ({ ok: true }) }, { warn: () => undefined });
const reason = 'Кабель, это электрики';

async function person(name: string, roles: string[], memberships: object[]) {
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', ids[name], name);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест передача сданной');
  for (const k of ['a', 'b']) ids[k] = (await call('admin', 'POST', '/services', { title: `Служба ${k}`, deliveryMode: 'manual', isDefault: k === 'a' })).body.id;
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'a', title: 'Течь', dueMinutes: 600, serviceId: ids.a })).body.id;
  await person('dispatcher', ['dispatcher'], []);
  await person('chiefa', ['chief'], [{ serviceId: ids.a, position: 'chief' }]);
  await person('workera', ['worker'], [{ serviceId: ids.a, position: 'worker' }]);
  await person('chiefb', ['chief'], [{ serviceId: ids.b, position: 'chief' }]);
});
afterAll(async () => t?.close());

const create = async (description = 'Капает') =>
  (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Выдуманная, 1' }, description })).body;
const ask = (who: string, id: string, to = 'b', why = reason) => call(who, 'POST', `/tasks/${id}/handovers`, { serviceId: ids[to], reason: why });
const answer = (who: string, id: string, step: string, body?: object) => call(who, 'POST', `/handovers/${id}/${step}`, body);
const task = async (id: string) => (await call('dispatcher', 'GET', `/tasks/${id}`)).body;
const history = async (id: string) => (await call('dispatcher', 'GET', `/tasks/${id}/history`)).body.items as { action: string }[];
const signals = async (id: string) => {
  await sweep();
  return (await t.admin.query(`select kind from core.signals where subject_id = $1 and ended_at is null`, [id])).rows.map((r) => r.kind);
};

const finished = async (text?: string) => {
  const x = await create(text);
  await call('dispatcher', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.workera });
  await call('workera', 'POST', `/tasks/${x.id}/complete`, { note: 'Перекрыл стояк' });
  return x;
};

describe.skipIf(!url)('диспетчер передал сам', () => {
  it('обратная просьба идёт службе, а не снова к нему; службы просили друг друга после этого — решает он', async () => {
    const x = await create();
    await call('dispatcher', 'POST', `/tasks/${x.id}/transfer`, { serviceId: ids.b, reason });
    const back = (await ask('chiefb', x.id, 'a')).body;
    expect(back).toMatchObject({ state: 'waiting', cause: null });
    expect((await answer('chiefa', back.id, 'accept')).body.state).toBe('accepted');
    expect((await ask('chiefa', x.id)).body).toMatchObject({ state: 'dispute', cause: 'repeat' });
  });

  it('спор был раньше его передачи — он уже закончен', async () => {
    const x = await create();
    const h = (await ask('chiefa', x.id)).body;
    await answer('chiefb', h.id, 'decline', { reason: 'Не наше' });
    await answer('dispatcher', h.id, 'settle', { serviceId: ids.a, reason: 'Ваша' });
    await call('dispatcher', 'POST', `/tasks/${x.id}/transfer`, { serviceId: ids.b, reason });
    expect((await ask('chiefb', x.id, 'a')).body).toMatchObject({ state: 'waiting', cause: null });
  });
});

describe.skipIf(!url)('своё сделали, остальное за другой службой', () => {
  const doneAt = async (id: string) => (await t.admin.query(`select done_at from core.tasks where id = $1`, [id])).rows[0].done_at;

  it('сданную работу просят принять без возврата; до ответа ждёт приёмки, потом — новая в той службе, отчёт цел', async () => {
    const x = await finished();
    const h = (await ask('chiefa', x.id)).body;
    expect(h).toMatchObject({ state: 'waiting', cause: null, task: { status: 'done' } });
    // Проверка причин сигналов просьбу по сданной работе не закрывает.
    expect(await signals(h.id)).toEqual(['transfer_request']);
    expect(await task(x.id)).toMatchObject({ status: 'done', serviceId: ids.a, handover: { id: h.id } });
    expect((await answer('chiefb', h.id, 'accept')).body.state).toBe('accepted');
    expect(await task(x.id)).toMatchObject({ status: 'new', serviceId: ids.b, assigneeId: null, dueAt: x.dueAt, resultNote: 'Перекрыл стояк', returnReason: null });
    expect(await doneAt(x.id)).toBeNull();
    expect((await history(x.id)).map((i) => i.action)).not.toContain('return');
  });

  it('приняли работу — просьба закрыта; вернули — просьба остаётся', async () => {
    const x = await finished();
    const h = (await ask('chiefa', x.id)).body;
    expect((await call('chiefa', 'POST', `/tasks/${x.id}/return`, { reason: 'Переделать' })).status).toBe(200);
    expect((await task(x.id)).handover).toMatchObject({ id: h.id });
    const y = await finished();
    const g = (await ask('chiefa', y.id)).body;
    expect((await call('chiefa', 'POST', `/tasks/${y.id}/confirm`, {})).status).toBe(200);
    expect(await task(y.id)).toMatchObject({ status: 'closed', handover: null });
    expect((await answer('chiefb', g.id, 'accept')).body.code).toBe('handover_closed');
    expect(await signals(g.id)).toEqual([]);
  });

  it('спор по сданной работе решает диспетчер; сразу её не передают, закрытую — никак', async () => {
    const x = await finished();
    expect((await call('dispatcher', 'POST', `/tasks/${x.id}/transfer`, { serviceId: ids.b, reason })).body.code).toBe('bad_status');
    const h = (await ask('chiefa', x.id)).body;
    await answer('chiefb', h.id, 'decline', { reason: 'Не наше' });
    expect(await signals(h.id)).toEqual(['transfer_dispute']);
    expect((await answer('dispatcher', h.id, 'settle', { serviceId: ids.b, reason: 'Дом ваш' })).body.state).toBe('settled');
    expect(await task(x.id)).toMatchObject({ status: 'new', serviceId: ids.b });
    const y = await finished();
    await call('chiefa', 'POST', `/tasks/${y.id}/confirm`, {});
    expect((await ask('chiefa', y.id)).body.code).toBe('bad_status');
  });
});

describe.skipIf(!url)('сданная работа: авария и одновременность', () => {
  it('авария: сигнал живёт до решения человека, принять работу нельзя, передать можно; обычные слова о ремонте людей заново не зовут', async () => {
    const x = await finished('Из трубы хлещет вода, топит подвал');
    expect(await signals(x.id)).toContain('emergency');
    const alarm = async () => (await t.admin.query(`select round, accepted_at from core.signals where kind = 'emergency' and subject_id = $1`, [x.id])).rows;
    const before = await alarm();
    expect((await call('chiefa', 'POST', `/tasks/${x.id}/confirm`, {})).body.code).toBe('emergency_active');
    const h = (await ask('chiefa', x.id, 'b', 'Стояк перекрыли, нужно менять участок')).body;
    expect(h).toMatchObject({ state: 'waiting', task: { emergency: true } });
    expect(await signals(x.id)).toContain('emergency');
    expect(await alarm()).toEqual(before);
    expect((await answer('chiefb', h.id, 'accept')).body.state).toBe('accepted');
    expect(await task(x.id)).toMatchObject({ status: 'new', serviceId: ids.b, emergency: true });
    expect(await signals(x.id)).toContain('emergency');
  });

  it('одновременно: приняли работу и согласились взять — проходит одно', async () => {
    for (let i = 0; i < 5; i++) {
      const x = await finished();
      const h = (await ask('chiefa', x.id)).body;
      const both = await Promise.all([answer('chiefb', h.id, 'accept'), call('chiefa', 'POST', `/tasks/${x.id}/confirm`, {})]);
      expect(both.filter((r) => r.status === 200)).toHaveLength(1);
      expect((await task(x.id)).status).toBe(both[0]!.status === 200 ? 'new' : 'closed');
    }
  });
});
