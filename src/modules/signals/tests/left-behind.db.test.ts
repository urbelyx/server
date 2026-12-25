// Свои находки перед четвёртым ревью: дубль отменили, а у заявки, из-за которой его отменили, исправили дом. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { url } from '../../../testing/db.ts';
import { taskFromCall } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест 4-Е');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

let n = 40;
const house = async () => {
  const text = `ул. Выдуманная, ${++n}`;
  return { houseId: (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text }])).rows[0].id as string, text };
};
type House = Awaited<ReturnType<typeof house>>;
const at = async (h: House) => (await k.sql(
  `select id, number, status, hazard, description from core.tasks where org_id = $1 and house_id = $2 and status <> 'cancelled' order by created_at`, [k.orgId, h.houseId])).rows;
const signalOf = async (id: string) => (await k.sql(
  `select s.id from core.signals s join core.tasks t on s.subject_id = coalesce(t.emergency_group, t.id) where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [id])).rows[0];
const cancel = async (id: string) => (await k.call('duty', 'POST', `/tasks/${id}/cancel`, { reason: 'Дубль' })).status;
/** Две заявки одной подтверждённой аварии. */
const pair = async (h: House, first: string, second = first) => {
  const a = await k.phoneCall(first, k.ids.wt!, h.houseId);
  await k.run();
  expect((await k.call('duty', 'POST', `/signals/${(await signalOf(a)).id}/confirm`)).status).toBe(200);
  const b = await k.phoneCall(second, k.ids.wt!, h.houseId);
  // Обращение о людях к подтверждённой аварии молча не присоединяется: одна авария — решение человека.
  await k.sql(`update core.tasks set emergency_group = (select coalesce(emergency_group, id) from core.tasks where id = $1) where id in ($1, $2)`, [a, b]);
  return { a, b };
};

describe.skipIf(!url)('4: отменили дубль, а у оставшейся заявки исправили дом', () => {
  it('[4-F1] диспетчер исправил дом — прежний дом не забыт: новая заявка, тревога, ссылка в отменённой', async () => {
    const [x, y] = [await house(), await house()];
    const { a, b } = await pair(x, 'Пахнет газом в подъезде');
    expect(await cancel(a)).toBe(200);
    expect((await k.call('duty', 'PATCH', `/tasks/${b}`, { address: y })).status).toBe(200);
    const [left, ...more] = await at(x);
    expect(more).toEqual([]);
    expect(left).toMatchObject({ status: 'new', hazard: 'gas' });
    const { number } = (await k.sql(`select number from core.tasks where id = $1`, [a])).rows[0];
    expect(left.description).toContain(`Дополнение к заявке №${number}: Пахнет газом в подъезде`);
    expect((await k.sql(`select 1 from audit.journal where object_id = $1 and details->>'continuedAs' = $2`, [a, left.id])).rowCount).toBe(1);
    await k.run();
    expect(await signalOf(left.id)).toBeDefined();
    expect(await signalOf(b)).toBeDefined();
  });

  it('[4-F1] дом исправил оператор в записи звонка — то же самое, и все опасности сразу', async () => {
    const [x, y] = [await house(), await house()];
    const text = 'Застряли в лифте, и пахнет газом';
    const { a, b } = await pair(x, text);
    expect(await cancel(a)).toBe(200);
    const { external } = (await k.sql(`select source_external_id as external from core.tasks where id = $1`, [b])).rows[0];
    await withOrg(k.t.appPool, k.orgId, (db) => taskFromCall(db, k.orgId, k.ids.duty!, {
      sourceId: external, receivedAt: new Date().toISOString(), workTypeId: k.ids.wt!, serviceId: k.ids.svc!, topicLabel: 'Отопление', text,
      address: y, applicantPhone: null, externalDueAt: null, state: 'transferred',
    }, b));
    expect(await at(y)).toMatchObject([{ id: b }]);
    const [left] = await at(x);
    await k.run();
    expect((await k.card(left.id)).dangers.map((d: { kind: string }) => d.kind).sort()).toEqual(['gas', 'lift_trapped']);
  });

  it('[4-F1] у отменённой заявки описание во весь предел: новая есть, причина видна, полный текст в ходе заявки', async () => {
    const [x, y] = [await house(), await house()];
    const text = `${'Пахнет газом в подъезде. '.repeat(80).slice(0, 1999)}.`;
    const { a, b } = await pair(x, text);
    expect(await cancel(a)).toBe(200);
    expect((await k.call('duty', 'PATCH', `/tasks/${b}`, { address: y })).status).toBe(200);
    const [left] = await at(x);
    expect(left).toMatchObject({ status: 'new', hazard: 'gas' });
    expect(left.description).toContain('Полный текст в ходе заявки');
    expect(left.description).toContain('Здесь ещё не проверяли.');
    expect((await k.sql(`select sum(length(text))::int as n from core.task_notes where task_id = $1`, [left.id])).rows[0].n).toBeGreaterThan(2000);
  });
});

describe.skipIf(!url)('4: дубль отменили — лишней заявки нет', () => {
  it('[4-F1] о прежнем доме ещё говорит третья заявка или опасность уже закончили — лишней заявки нет', async () => {
    const [x, y, z] = [await house(), await house(), await house()];
    const { a, b } = await pair(x, 'Пахнет газом в подъезде');
    const c = await k.phoneCall('Пахнет газом на лестнице', k.ids.wt!, x.houseId);
    expect(await cancel(a)).toBe(200);
    expect((await k.call('duty', 'PATCH', `/tasks/${b}`, { address: y })).status).toBe(200);
    expect(await at(x)).toMatchObject([{ id: c }]);

    const ended = await pair(z, 'Пахнет газом в подъезде');
    expect(await cancel(ended.a)).toBe(200);
    await k.run();
    expect((await k.end(ended.b)).status).toBe(200);
    expect((await k.call('duty', 'PATCH', `/tasks/${ended.b}`, { address: y })).status).toBe(200);
    expect(await at(z)).toEqual([]);
  });
});
