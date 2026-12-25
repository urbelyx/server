// Гонки и обходы вокруг аварии после исправлений третьего ревью. Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест гонки сигнала');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());
let houses = 800;
const house = async () =>
  (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }])).rows[0].id as string;
const post = (who: string, path: string, body: object = {}) => k.call(who, 'POST', path, body);
const card = async (id: string) => (await k.call('duty', 'GET', `/signals?scope=all&taskId=${id}`)).body.items.find((s: { kind: string }) => s.kind === 'emergency');
const get = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;
const live = async (id: string) => { await k.run(); return (await card(id))?.state; };
const ROUNDS = 6;
const basis = 'Проверили на месте';

describe.skipIf(!url)('гонки и обходы вокруг аварии', () => {
  it('[3-F1] «Авария устранена» одновременно с новым упоминанием: опасность не теряется', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await k.phoneCall('Пахнет газом', k.ids.wt!, await house());
      await k.run();
      const c = await card(id);
      const [end, edit] = await Promise.all([
        post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis }),
        k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Пахнет газом. Снова сильно пахнет газом' }),
      ]);
      expect([200, 409]).toContain(end.status);
      expect(edit.status).toBe(200);
      expect(await live(id)).toMatch(/open|accepted/);
    }
  });
  it('[3-F2] приёмка одновременно с новым упоминанием: закрытой с опасностью заявка не остаётся', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await k.phoneCall('Капает кран', k.ids.wt!, await house());
      await post('chief', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
      await post('worker', `/tasks/${id}/complete`);
      const [ok, edit] = await Promise.all([
        post('chief', `/tasks/${id}/confirm`), k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Капает кран. В подъезде пахнет газом' })]);
      expect(ok.status < 500 && edit.status < 500).toBe(true);
      if (edit.status === 200) expect((await get(id)).status).not.toBe('closed');
    }
  });
  it('[3-F3] «без выезда», отмена и приёмка двух последних заявок вперемешку: обе не исчезают, 500 нет', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const h = await house();
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1) ids.push(await k.phoneCall('Пахнет газом', k.ids.wt!, h));
      await k.run();
      for (const id of ids.slice(2)) expect((await post('duty', `/tasks/${id}/cancel`, { reason: 'Дубль' })).status).toBe(200);
      const r = await Promise.all([post('duty', `/tasks/${ids[0]}/cancel`, { reason: 'Дубль' }), post('duty', `/tasks/${ids[1]}/resolve`, { kind: 'consultation', note: 'Поговорили' })]);
      expect(Math.max(...r.map((x) => x.status))).toBeLessThan(500);
      expect([(await get(ids[0]!)).status, (await get(ids[1]!)).status]).toContain('new');
    }
  });
});

describe.skipIf(!url)('обходы вокруг аварии', () => {
  it('[3-F4] две опасности: снята одна — сигнал и запрет приёмки держатся; снята вторая — кончился', async () => {
    const id = await k.phoneCall('Пахнет газом, искрит щиток, вода течёт на щиток', k.ids.wt!, await house());
    await k.run();
    let c = await card(id);
    const ids = c.dangers.map((d: { id: string }) => d.id);
    expect(ids.length).toBeGreaterThan(1);
    expect((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis })).status).toBe(400);
    expect((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis, dangers: [randomUUID()] })).status).toBe(409);
    expect((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis, dangers: [] })).status).toBeGreaterThanOrEqual(400);
    expect((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis, dangers: [ids[0]] })).status).toBe(200);
    expect(await live(id)).toMatch(/open|accepted/);
    expect((await post('duty', `/tasks/${id}/cancel`, { reason: 'Ошибка' })).status).toBe(409);
    c = await card(id);
    expect((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis, dangers: ids.slice(1) })).status).toBe(200);
    await k.run();
    expect((await k.signal('emergency', id)).ended_at).not.toBeNull();
  });
  it('[3-F5] смена вида работ, службы и адреса аварию не гасит', async () => {
    const id = await k.phoneCall('Пахнет газом', k.ids.wt!, await house());
    await k.run();
    expect((await post('duty', `/tasks/${id}/classify`, { workTypeId: k.ids.wt2 })).status).toBeLessThan(500);
    expect(await live(id)).toMatch(/open|accepted/);
    expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Капает кран' })).status).toBe(200);
    expect(await live(id)).toMatch(/open|accepted/);
  });
});
