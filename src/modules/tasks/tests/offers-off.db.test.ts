// Раздачу выключили в организации или у службы: прежнее предложение принять нельзя никогда. Второе ревью, замечание 4. Данные выдуманные.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';

const k = new Kit(['w1', 'w2', 'w3']);
const org = async (taskOffers: boolean) => expect((await k.call('admin', 'PATCH', '/settings', { taskOffers })).status).toBe(200);
const service = async (on: boolean, mode = 'manual') =>
  expect((await k.call('admin', 'PATCH', `/services/${k.ids.svc}`, { deliveryMode: on ? 'on_duty' : mode })).status).toBe(200);
const SWITCH = [['организация', org], ['служба', service]] as const;
const closed = { status: 409, body: { code: 'offer_closed' } };

beforeAll(async () => {
  if (!url) return;
  await k.start('Тест выключения раздачи');
  for (const w of k.names) await k.shift(w, -1, 10);
}, 60_000);
afterEach(async () => {
  if (!url) return;
  await k.clear();
  await org(true);
  await service(true);
});
afterAll(async () => k.t?.close());

async function offered() {
  const x = await k.task();
  const [who] = await k.pending(x.id);
  return { id: x.id as string, who: who!, old: await k.offerId(who!, x.id) };
}
const pendingLoad = async () => (await k.t.admin.query(
  `select count(*)::int as n from core.task_offers where org_id = $1 and status = 'offered'`, [k.orgId])).rows[0].n as number;
const journal = async (id: string, action: string) => (await k.t.admin.query(
  `select details from audit.journal where object_id = $1 and action = $2`, [id, action])).rows.map((r) => r.details as { reason: string; personIds: string[] });

describe.skipIf(!url)('тест второго ревью', () => {
  it('disable offers after escalation', async () => {
    const x = await k.task();
    await k.run(6);
    await k.run(11);
    const [w] = await k.pending(x.id);
    const old = await k.offerId(w!, x.id);
    expect((await k.get(x.id)).dispatch.state).toBe('alerted');
    expect((await k.call('admin', 'PATCH', '/settings', { taskOffers: false })).status).toBe(200);
    await k.run(12);
    const result = await k.accept(w!, x.id, old);
    expect(result.status).toBe(409);
  });
});

describe.skipIf(!url).each(SWITCH)('выключили: %s', (_name, turn) => {
  it('ответ пришёл до фоновой проверки — принять и отказаться нельзя, предложений в загрузке и в списке нет', async () => {
    const { id, who, old } = await offered();
    await turn(false);
    expect(await pendingLoad()).toBe(0);
    expect((await k.call(who, 'GET', '/me/offers')).body.items).toEqual([]);
    expect(await k.accept(who, id, old)).toMatchObject(closed);
    expect(await k.decline(who, id, 'busy', old)).toMatchObject(closed);
    const [entry, ...more] = await journal(id, 'tasks.offers_closed');
    expect(entry).toMatchObject({ reason: 'switched_off' });
    expect(entry!.personIds).toHaveLength(2);
    expect(more).toEqual([]);
  });

  it('руководителя уже позвали — заявка переходит человеку один раз, назначить можно', async () => {
    const { id, who, old } = await offered();
    await k.run(6);
    await k.run(11);
    await turn(false);
    expect(await k.run(12)).toBe(1);
    expect(await k.run(13)).toBe(0);
    expect(await k.get(id)).toMatchObject({ status: 'new', attentionReason: 'switched_off', dispatch: { state: 'manual', pending: 0 } });
    expect(await k.alerts(id)).toEqual(['not_accepted', 'switched_off']);
    const { rows } = await k.t.admin.query(`select kind from core.signals where subject_id = $1 and ended_at is null`, [id]);
    expect(rows).toEqual([{ kind: 'not_accepted' }]);
    expect(await k.accept(who, id, old)).toMatchObject(closed);
    expect((await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids[who] })).body).toMatchObject({ status: 'assigned', assigneeId: k.ids[who] });
  });
});

describe.skipIf(!url).each(SWITCH)('выключили и включили: %s', (_name, turn) => {
  it('включили снова до фоновой проверки — прежнее не оживает, подбор идёт с начала', async () => {
    const { id, who, old } = await offered();
    await turn(false);
    await turn(true);
    expect(await k.accept(who, id, old)).toMatchObject(closed);
    await k.run();
    await k.run();
    expect(await k.accept(who, id, old)).toMatchObject(closed);
    const [next] = await k.pending(id);
    expect((await k.accept(next!, id)).status).toBe(200);
  });

  it('включили снова после фоновой проверки — прежнее не оживает', async () => {
    const { id, who, old } = await offered();
    await turn(false);
    await k.run();
    await turn(true);
    await k.run();
    expect(await k.accept(who, id, old)).toMatchObject(closed);
  });

  it('выключение и ответы одновременно — либо приняли раньше, либо отказ; открытых предложений не остаётся', async () => {
    for (let i = 0; i < 8; i++) {
      const { id, who, old } = await offered();
      const other = (await k.pending(id)).find((w) => w !== who)!;
      const [res, no] = await Promise.all([k.accept(who, id, old), k.decline(other, id), turn(false), k.run(), k.run(6)]);
      expect([200, 409]).toContain(res.status);
      expect([200, 409]).toContain(no.status);
      expect(await pendingLoad()).toBe(0);
      expect(await k.get(id)).toMatchObject(res.status === 200 ? { status: 'assigned', assigneeId: k.ids[who] } : { status: 'new', assigneeId: null });
      expect((await k.accept(who, id, old)).status).toBe(res.status);
      await k.clear();
      await turn(true);
    }
  });
});

describe.skipIf(!url)('границы', () => {
  it('ответ, начатый раньше, выключение ждёт; начатый позже — отказ', async () => {
    const { id, who, old } = await offered();
    const gate = await k.t.admin.connect();
    try {
      await gate.query('begin');
      await gate.query(`select pg_advisory_xact_lock_shared(hashtextextended('offers:' || $1, 0))`, [k.orgId]);
      const off = org(false);
      await expect.poll(async () => (await k.t.admin.query(
        `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`)).rows[0].n).toBe(1);
      const late = k.accept(who, id, old);
      await gate.query('commit');
      await off;
      expect(await late).toMatchObject(closed);
    } finally {
      gate.release();
    }
  });

  it('выключили у одной службы — предложения другой живы', async () => {
    const { id, who } = await offered();
    const other = (await k.call('admin', 'POST', '/services', { title: 'Соседняя', deliveryMode: 'on_duty' })).body.id;
    await k.call('admin', 'PATCH', `/services/${other}`, { deliveryMode: 'via_master' });
    await k.call('admin', 'PATCH', '/settings', { emergencyThreshold: 5 });
    expect((await k.accept(who, id)).status).toBe(200);
  });

  it('правка другой настройки одновременно с выключением раздачу не возвращает', async () => {
    for (let i = 0; i < 5; i++) {
      await org(true);
      await Promise.all([k.call('admin', 'PATCH', '/settings', { emergencyThreshold: 4 + i }), org(false), k.call('admin', 'PATCH', '/settings', { emergencyWindowMinutes: 61 + i })]);
      expect((await k.call('admin', 'GET', '/settings')).body.taskOffers).toBe(false);
    }
  });
});
