// Свои находки перед четвёртым ревью: опасность в записи о плановых работах, отменённое отключение, правка записи. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/outages.ts';
let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест 4-В');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());
const row = async (id: string) => (await k.sql(`select status, hazard, outage_link, address->>'houseId' as h, emergency_group g from core.tasks where id = $1`, [id])).rows[0];
describe.skipIf(!url)('4: опасность в записи о плановых работах, отменённое отключение', () => {
  it.each(['Плановый ремонт отопления, в подъезде пахнет газом', 'Плановые работы. Человек застрял в лифте', 'Плановое отключение, искрит щиток, дым в подъезде'])('[4-C1] плановое + опасность «%s» — заявка с опасностью', async (text) => {
    const c = await k.phone('h4', text, { topicText: 'Прочее', topicCode: 'ПРОЧ' });
    expect(await row(c.id)).toMatchObject({ status: 'new', hazard: expect.any(String) });
  });
  it('[4-C2] черновик оповещения, потом в запись дописали газ — заявка', async () => {
    const e = { externalId: 'n2', topicText: 'Прочее', topicCode: 'ПРОЧ' };
    await k.phone('h4', 'Плановое отключение воды с 9 до 12', e);
    await k.phone('h4', 'Плановое отключение воды с 9 до 12. Пахнет газом в подъезде', e);
    const { rows } = await k.sql(`select count(*)::int n from core.tasks where org_id=$1 and hazard='gas' and description like '%с 9 до 12%'`, [k.orgId]);
    expect(rows[0].n).toBe(1);
  });
  it('[4-C3] вид работ «оповещение» и газ в тексте', async () => {
    const wt = await k.ok('admin', 'POST', '/work-types', { code: 'plan1', title: 'Плановые работы и отключения', dueMinutes: 240, notification: true });
    await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ПЛАН', workTypeId: wt.id }] });
    const c = await k.phone('h4', 'После работ пахнет газом', { topicText: 'План', topicCode: 'ПЛАН' });
    expect(await row(c.id)).toMatchObject({ hazard: 'gas' });
  });
  it('[4-C4] отключение отменили — закрытые им жалобы возвращаются', async () => {
    const o = await k.outage('lead', [k.place('h1')]);
    const c = await k.phone('h1', 'нет холодной воды');
    const l = await k.ok('lead', 'POST', `/outages/${o.id}/tasks`, { taskIds: [c.id] });
    expect(l.items[0].linked, JSON.stringify(l)).toBe(true);
    await k.ok('lead', 'POST', `/outages/${o.id}/cancel`, { reason: 'Ошибка, отключения не было' });
    expect((await row(c.id)).status).toBe('new');
  });
  it('[4-C5] правка опечатки в записи после новой заявки об опасности — второй новой заявки нет', async () => {
    const e = { externalId: 'n5' };
    const c = await k.phone('h3', 'капает кран', e);
    await k.ok('disp', 'POST', `/tasks/${c.id}/cancel`, { reason: 'Дубль' });
    await k.phone('h3', 'капает кран, пахнет газом в подъезде', e);
    await k.phone('h3', 'капает кран, пахнет газом в подьезде', e);
    await k.phone('h3', 'капает кран, пахнет газом в подъезде. Код домофона 12', e);
    const { rows } = await k.sql(`select hazard from core.tasks where org_id=$1 and description like '%капает кран%' order by number`, [k.orgId]);
    expect(rows.filter((r) => r.hazard === 'gas')).toHaveLength(1);
  });
});
