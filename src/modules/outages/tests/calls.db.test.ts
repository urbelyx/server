// Звонки учётной системы во время отключения (решение владельца 23.12): каждый отдельно, решает диспетчер.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { at, Kit } from '../../../testing/outages.ts';

let k: Kit;
let water: { id: string };
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест звонков при отключении');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
  water = await k.outage('lead', [k.place('h1'), k.place('h2')]);
});
afterAll(async () => k?.close());
const waiting = { status: 'new', needsAttention: true, attentionReason: 'outage_check', assigneeId: null };

describe.skipIf(!url)('звонок во время отключения', () => {
  it('своя задача, связана, ждёт диспетчера; повторная загрузка её не удваивает', async () => {
    const c = await k.phone('h1', 'нет холодной воды', { externalId: 'same' });
    expect(await k.task(c.id)).toMatchObject({ ...waiting, outage: { id: water.id, link: 'check' } });
    const again = await k.phone('h1', 'нет холодной воды', { externalId: 'same' });
    expect(again).toMatchObject({ id: c.id, reply: { created: 0, unchanged: 1 } });
    const assign = await k.call('disp', 'POST', `/tasks/${c.id}/assign`, { assigneeId: k.ids.lead });
    expect(assign).toMatchObject({ status: 409, body: { code: 'outage_check' } });
  });

  it('пять звонков — пять задач и ни одной ложной «аварии»; массовое подтверждение закрывает их без ремонта', async () => {
    const calls = [];
    for (let i = 0; i < 5; i++) calls.push((await k.phone('h2', 'нет воды')).id);
    expect(new Set(calls).size).toBe(5);
    for (const id of calls) expect(await k.task(id)).toMatchObject({ ...waiting, emergencyGroup: null });
    const list = await k.ok('disp', 'GET', `/tasks?outageId=${water.id}&outageLink=check`);
    expect(list.items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(calls));
    const foreign = (await k.phone('h3', 'нет воды')).id;
    const r = await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [...calls, foreign] });
    expect(r.items.map((x: { linked: boolean }) => x.linked)).toEqual([true, true, true, true, true, false]);
    expect(r.items.at(-1).code).toBe('not_covered');
    for (const id of calls) expect(await k.task(id)).toMatchObject({ status: 'closed', resolution: 'outage', outage: { link: 'linked' } });
    expect((await k.ok('disp', 'GET', `/outages/${water.id}`)).reports).toMatchObject({ linked: 5 });
    expect((await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [calls[0]] })).items[0].linked).toBe(true);
  });

  it('«на ремонт» — обычная заявка: и до подтверждения, и после ошибочного', async () => {
    const a = await k.phone('h1', 'нет воды');
    const t1 = await k.task(a.id);
    expect(await k.ok('disp', 'POST', `/tasks/${a.id}/outage-repair`, { expectedVersion: t1.version })).toMatchObject({ status: 'new', outage: null });
    const b = await k.phone('h1', 'нет воды');
    await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [b.id] });
    const back = await k.ok('disp', 'POST', `/tasks/${b.id}/outage-repair`, {});
    expect(back).toMatchObject({ status: 'new', resolution: null, outage: null });
    expect(Date.parse(back.dueAt)).toBeGreaterThan(Date.now());
    expect((await k.call('disp', 'POST', `/tasks/${b.id}/outage-repair`, {})).body.code).toBe('no_outage');
  });
});

describe.skipIf(!url)('обычный и аварийный порядок', () => {
  it.each([
    ['своя неисправность', 'нет воды, течёт кран'], ['только у него', 'нет воды только у нас, у соседей есть'],
    ['опасность', 'нет воды, пахнет газом'], ['другой ресурс', 'нет отопления'], ['один из двух работает', 'нет холодной и горячей воды'],
  ])('%s', async (_, text) => {
    const t = await k.task((await k.phone('h1', text)).id);
    expect(t.outage).toBeNull();
    expect(t.attentionReason).not.toBe('outage_check');
  });

  it('звонок до начала отключения и по неподтверждённой записи не связывается', async () => {
    expect((await k.task((await k.phone('h1', 'нет воды', { receivedAt: at(-90) })).id)).outage).toBeNull();
    const draft = await k.ok('lead', 'POST', '/outages', k.input([k.place('h3')]));
    expect((await k.task((await k.phone('h3', 'нет воды')).id)).outage).toBeNull();
    await k.ok('lead', 'POST', `/outages/${draft.id}/cancel`, { reason: 'Проверка' });
  });

  it('срок прошёл — диспетчеру с другой пометкой', async () => {
    await k.sql(`update core.outages set planned_end_at = now() - interval '10 minutes' where id = $1`, [water.id]);
    expect(await k.task((await k.phone('h1', 'нет воды')).id)).toMatchObject({ ...waiting, attentionReason: 'outage_overdue' });
  });

  it('после восстановления дома новые жалобы — самостоятельные заявки, в другом доме связь остаётся', async () => {
    await k.ok('lead', 'POST', `/outages/${water.id}/restore`, { places: [k.place('h1')], restoredAt: at(-5) });
    expect((await k.task((await k.phone('h1', 'нет воды')).id)).outage).toBeNull();
    expect((await k.task((await k.phone('h2', 'нет воды')).id)).outage).toMatchObject({ id: water.id });
    // Записан с опозданием, но звонили ещё до восстановления.
    expect((await k.task((await k.phone('h1', 'нет воды', { receivedAt: at(-20) })).id)).outage).toMatchObject({ id: water.id });
  });
});

describe.skipIf(!url)('плановое отключение из учётной системы', () => {
  it('черновик для подтверждения, а не заявка; отключение оформляется из него один раз', async () => {
    const n = await k.phone('h3', 'Плановое отключение холодной воды 24.12 с 9 до 17');
    const notices = (await k.ok('disp', 'GET', '/notices')).items;
    expect(notices).toEqual([expect.objectContaining({ id: n.id, status: 'draft', outageId: null })]);
    const body = k.input([k.place('h3')], { kind: 'planned', actualStartAt: null, plannedStartAt: at(600), plannedEndAt: at(900), source: { kind: 'accounting' }, noticeId: n.id });
    const o = await k.ok('lead', 'POST', '/outages', body);
    expect(o).toMatchObject({ state: 'draft', noticeId: n.id });
    expect((await k.ok('disp', 'GET', '/notices')).items[0].outageId).toBe(o.id);
    expect((await k.call('lead', 'POST', '/outages', { ...body, resource: 'heating' })).body.code).toBe('notice_used');
  });

  it('жалоба рядом со словом «плановое» остаётся заявкой', async () => {
    const c = await k.phone('h3', 'нет воды, почему не предупредили о плановом отключении');
    expect((await k.task(c.id)).id).toBe(c.id);
  });
});
