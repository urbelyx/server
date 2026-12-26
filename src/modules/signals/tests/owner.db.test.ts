// Обязательные сценарии владельца 24.12.2026: смешанные слова, несколько опасностей, одновременная отмена, некому поручить. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест дополнения о сигнале');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());
let houses = 600;
const house = async () =>
  (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }])).rows[0].id as string;
const post = (path: string, body: object = {}) => k.call('duty', 'POST', path, body);

describe.skipIf(!url)('E. сигнал', () => {
  it.each(['Запах газа устранили, но сейчас снова пахнет', 'Газом не пахло, а теперь пахнет газом', 'Вроде газом уже не пахнет, хотя у соседей пахнет газом', 'Пожар потушили, но опять дымит'])(
    '[3-D2] %s — тревога', async (text) => {
      const id = await k.phoneCall(text, k.ids.wt!, await house());
      await k.run();
      expect((await k.signal('emergency', id))?.ended_at).toBeNull();
    });
  it.each(['Сейчас газом не пахнет, капает кран'])('[3-D2] %s — тревоги нет', async (text) => {
    const id = await k.phoneCall(text, k.ids.wt!, await house());
    await k.run();
    expect(await k.signal('emergency', id)).toBeUndefined();
  });
  it('[3-D4] две последние заявки аварии отменяют одновременно — вместе они не исчезают', async () => {
    const res: number[][] = [];
    for (let round = 0; round < 5; round += 1) {
      const h = await house();
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1) ids.push(await k.phoneCall('Пахнет газом', k.ids.wt!, h));
      await k.run();
      for (const id of ids.slice(2)) await post(`/tasks/${id}/cancel`, { reason: 'Дубль' });
      const two = await Promise.all(ids.slice(0, 2).map((id) => post(`/tasks/${id}/cancel`, { reason: 'Дубль' })));
      res.push(two.map((r) => r.status).sort());
    }
    expect(res).toEqual(Array.from({ length: 5 }, () => [200, 409]));
  });
  it('[3-D6] нет ни диспетчера, ни начальника, ни заместителя — авария видна и доходит до директора', async () => {
    await k.person('boss', ['director']);
    await k.absent('duty'); await k.absent('chief');
    const id = await k.phoneCall('Пахнет газом', k.ids.wt!, await house());
    const told = await k.run();
    for (const min of [15, 60, 180]) told.push(...(await k.run(min)));
    expect(told).toContain('boss:emergency');
    expect((await k.signal('emergency', id)).ended_at).toBeNull();
    await k.back('duty'); await k.back('chief');
  });
  it('[3-D6] нет вообще никого — сигнал открыт, помечен и виден; первый появившийся его получает', async () => {
    for (const who of ['duty', 'chief', 'boss']) await k.sql(`update core.people set active = false where id = $1`, [k.ids[who]]);
    const id = await k.phoneCall('Пахнет газом', k.ids.wt!, await house());
    for (const min of [0, 15, 60]) expect(await k.run(min)).toEqual([]);
    expect(await k.signal('emergency', id)).toMatchObject({ ended_at: null, unreached: true });
    await k.person('late', ['dispatcher']);
    expect(await k.card(id, 'late')).toMatchObject({ state: 'open', unreached: true });
    await k.run(120);
    expect(k.sent.filter((s) => s.data.taskId === id).map((s) => s.who)).toEqual(['late']);
  });
});
