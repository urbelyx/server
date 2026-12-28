// Связь с внешней базой пропадала. Всё, что в ней появилось за это время, поднимает тревогу, сколько бы простой ни длился;
// история, загруженная при первом подключении, людей не зовёт. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { botKit, type BotKit } from './bot-kit.ts';

let b: BotKit;
let next = 0;
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
beforeAll(async () => {
  if (url) b = await botKit('Тест простоя внешней базы');
});
afterAll(async () => b?.k.close());

/** Пачка от агента: сколько часов назад записан звонок и что в нём. Дом у каждого свой, если не указан. */
const push = async (...calls: { hours: number; text: string; house?: string; state?: string }[]): Promise<string[]> => {
  const items = calls.map((c) => ({
    externalId: `z${(next += 1)}`, receivedAt: ago(c.hours), topicCode: 'ПРОЧЕЕ', text: c.text, address: c.house ? { text: 'ул. Выдуманная, 15', houseExternalId: c.house } : { text: `ул. Простойная, ${next}` }, state: c.state ?? 'transferred',
  }));
  const r = await b.k.t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items }, b.agent);
  expect(r.body).toMatchObject({ created: items.length, rejected: [] });
  const { rows } = await b.k.sql(`select external_id, task_id from integration.calls where org_id = $1`, [b.k.orgId]);
  return items.map((i) => rows.find((x) => x.external_id === i.externalId).task_id);
};
const called = async (id: string) => (await b.k.sql(`select 1 from core.signals s join core.tasks t on s.subject_id = coalesce(t.emergency_group, t.id)
  where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [id])).rowCount === 1;

describe.skipIf(!url)('записи, пришедшие с опозданием', () => {
  it('[4-K1] первое подключение: трёхдневная история — только пометка, вчерашнее — тревога', async () => {
    const [old, recent] = await push({ hours: 72, text: 'Пахнет газом' }, { hours: 20, text: 'Пахнет газом' });
    await b.k.run();
    expect([await called(old!), await called(recent!)]).toEqual([false, true]);
    expect((await b.k.task(old!)).hazard).toBe('gas');
  });

  it('[4-K2] связи не было неделю: всё опасное за это время зовёт людей, какой бы пачкой ни пришло', async () => {
    await b.k.sql(`update core.tasks set created_at = now() - interval '30 days' where org_id = $1`, [b.k.orgId]);
    const first = await push({ hours: 160, text: 'Пахнет газом' }, { hours: 100, text: 'Мигает лампа' });
    const second = await push({ hours: 50, text: 'Искрит щиток в подъезде' }, { hours: 30, text: 'Застряли в лифте', state: 'finished' });
    const heard = (await b.k.run()).filter((x) => x.endsWith(':emergency'));
    expect(heard.length).toBeGreaterThan(0);
    expect(await Promise.all([...first, ...second].map(called))).toEqual([true, false, true, true]);
  });

  it('[4-K3] три обращения одного дома за простой — тоже возможная авария', async () => {
    const ids = await push(...[70, 70.1, 70.2].map((hours) => ({ hours, text: 'Холодно в квартире', house: 'h15' })));
    await b.k.run();
    expect(await called(ids[2]!)).toBe(true);
  });

  it('[4-K4] запись старше подключения, даже изменённая сегодня, людей не зовёт', async () => {
    const [id] = await push({ hours: 24 * 40, text: 'Пахнет газом' });
    await b.k.run();
    expect(await called(id!)).toBe(false);
  });
});
