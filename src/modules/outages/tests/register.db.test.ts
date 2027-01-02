// Реестр: кому что можно, повторы, восстановление по частям, история, прошедший срок.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { runOutageChecks } from '../index.ts';
import { at, Kit } from '../../../testing/outages.ts';

let k: Kit;
const done = async (id: string) => k.ok('lead', 'POST', `/outages/${id}/restore`, {});
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест отключения');
  await k.person('lead', ['chief'], k.ids.a);
  await k.person('other', ['chief'], k.ids.b);
  await k.person('worker', ['worker'], k.ids.a, 'worker');
  await k.person('grid', ['worker'], k.ids.power, 'worker');
  await k.powers('lead', k.ids.a!);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('полномочия', () => {
  it('роль сама по себе не даёт права: диспетчер видит, но не регистрирует; работнику не видно', async () => {
    expect((await k.call('disp', 'GET', '/outages')).status).toBe(200);
    expect((await k.call('disp', 'POST', '/outages', k.input([k.place('h1')]))).status).toBe(403);
    expect((await k.call('worker', 'GET', '/outages')).status).toBe(403);
  });

  it('каждое право отдельно: зарегистрировать можно, подтвердить и завершить — нет', async () => {
    const d = await k.give('disp', 'outage_register', null);
    const o = await k.ok('disp', 'POST', '/outages', k.input([k.place('h1')]));
    expect(o).toMatchObject({ state: 'draft', active: false, can: { edit: true, supplement: true, confirm: false, restore: false, cancel: false } });
    expect((await k.call('disp', 'POST', `/outages/${o.id}/confirm`, {})).status).toBe(403);
    await k.ok('lead', 'POST', `/outages/${o.id}/confirm`, {});
    expect((await k.call('disp', 'POST', `/outages/${o.id}/restore`, {})).status).toBe(403);
    await done(o.id);
    await k.ok('hr', 'POST', `/delegations/${d.id}/end`, { reason: 'Проверка окончена' });
    expect((await k.call('disp', 'POST', '/outages', k.input([k.place('h1')]))).status).toBe(403);
  });

  it('зона: участок действует только в своих домах, чужая запись ему не видна', async () => {
    expect((await k.call('lead', 'POST', '/outages', k.input([k.place('h4')], { serviceId: k.ids.a }))).status).toBe(403);
    expect((await k.call('lead', 'POST', '/outages', k.input([k.place('h1'), k.place('h4')]))).status).toBe(403);
    const o = await k.outage('lead', [k.place('h1')]);
    expect((await k.call('other', 'GET', `/outages/${o.id}`)).status).toBe(404);
    expect((await k.ok('other', 'GET', '/outages')).items).toEqual([]);
    await done(o.id);
  });

  it('служба без своих домов ведёт свои отключения в любых домах', async () => {
    await k.powers('grid', k.ids.power!);
    const o = await k.outage('grid', [k.place('h1'), k.place('h4')], { resource: 'electricity' });
    expect(o).toMatchObject({ serviceId: k.ids.power, state: 'confirmed', active: true, can: { restore: true } });
    await k.ok('grid', 'POST', `/outages/${o.id}/restore`, {});
  });
});

describe.skipIf(!url)('заместитель начальника', () => {
  it('получает только разрешённое к передаче, его действие отмечено в журнале', async () => {
    await k.person('chief', ['chief'], k.ids.b);
    await k.person('deputy', ['master'], k.ids.b, 'master');
    const reason = 'Распоряжение (проверка)';
    const own = { personId: k.ids.chief, serviceId: k.ids.b, reason };
    await k.ok('hr', 'POST', '/delegations', { ...own, kind: 'outage_register', toDeputy: true });
    await k.ok('hr', 'POST', '/delegations', { ...own, kind: 'outage_confirm' });
    await k.ok('hr', 'POST', `/services/${k.ids.b}/stand-ins`, { personId: k.ids.deputy, kind: 'deputy', endsAt: at(600), reason });
    const o = await k.ok('deputy', 'POST', '/outages', k.input([k.place('h4')]));
    expect((await k.call('deputy', 'POST', `/outages/${o.id}/confirm`, {})).status).toBe(403);
    const { rows } = await k.sql(`select details from audit.journal where object_id = $1 and action = 'outages.registered'`, [o.id]);
    expect(rows[0].details.deputyIn).toBeTruthy();
    await k.ok('chief', 'POST', `/outages/${o.id}/cancel`, { reason });
  });
});

describe.skipIf(!url)('повторы', () => {
  it('тот же ресурс, дом и время — 409 с существующей записью; её дополняют', async () => {
    const o = await k.outage('lead', [k.place('h1')]);
    const again = await k.call('lead', 'POST', '/outages', k.input([k.place('h1', { entrances: ['2'] }), k.place('h2')]));
    expect(again).toMatchObject({ status: 409, body: { code: 'outage_exists', existing: [{ id: o.id, can: { supplement: true } }] } });
    expect((await k.call('lead', 'POST', `/outages/${o.id}/places`, { places: [k.place('h1')] })).body.code).toBe('nothing_new');
    const more = await k.ok('lead', 'POST', `/outages/${o.id}/places`, { places: [k.place('h2')] });
    expect(more).toMatchObject({ can: { confirm: true } });
    expect(more.places.map((p: { confirmed: boolean }) => p.confirmed).sort()).toEqual([false, true]);
    expect((await k.call('lead', 'POST', '/outages', k.input([k.place('h1')], { resource: 'heating' }))).status).toBe(201);
    await done(o.id);
  });

  it('двое регистрируют одновременно — запись одна', async () => {
    const both = await Promise.all([1, 2].map(() => k.call('lead', 'POST', '/outages', k.input([k.place('h3')], { resource: 'gas' }))));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('устаревшая версия и неверные даты — отказ', async () => {
    const o = await k.outage('lead', [k.place('h1')], { resource: 'hot_water' });
    expect((await k.call('lead', 'POST', `/outages/${o.id}/restore`, { expectedVersion: 1 })).body.code).toBe('stale_version');
    expect((await k.call('lead', 'POST', `/outages/${o.id}/restore`, { restoredAt: at(60) })).status).toBe(400);
    expect((await k.call('lead', 'POST', `/outages/${o.id}/terms`, { plannedEndAt: at(-120) })).status).toBe(400);
    expect((await k.call('lead', 'POST', '/outages', k.input([k.place('h2')], { kind: 'planned', actualStartAt: null }))).status).toBe(400);
    await done(o.id);
  });
});

describe.skipIf(!url)('восстановление по частям и история', () => {
  it('дом, подъезд, стояк — по отдельности; завершается, когда восстановлено всё', async () => {
    const o = await k.outage('lead', [k.place('h1'), k.place('h2', { entrances: ['1', '2'], risers: ['кухня'] })]);
    const restore = (places: object[]) => k.call('lead', 'POST', `/outages/${o.id}/restore`, { places });
    expect((await restore([k.place('h2', { entrances: ['подъезд 1'] })])).body).toMatchObject({ state: 'confirmed' });
    expect((await restore([k.place('h2', { entrances: ['1'] })])).body.code).toBe('not_here');
    expect((await restore([k.place('h2')])).body.state).toBe('confirmed');
    // Подъезд внутри целиком отключённого дома: дом остаётся отключённым.
    const inside = (await restore([k.place('h1', { entrances: ['3'] })])).body;
    expect(inside.state).toBe('confirmed');
    expect((await restore([k.place('h1')])).body).toMatchObject({ state: 'finished', active: false });
    const { items } = await k.ok('lead', 'GET', `/outages/${o.id}/history`);
    expect(items.map((h: { action: string }) => h.action)).toEqual(['registered', 'confirmed', 'restored', 'restored', 'restored', 'finished']);
    expect(items[2]).toMatchObject({ actorName: 'Тест lead', places: ['ул. Выдуманная, 16, подъезд 1'] });
  });

  it('в восстановленном подъезде новое отключение; срок прежнего всё равно можно сдвинуть', async () => {
    const o = await k.outage('lead', [k.place('h1')], { plannedEndAt: at(60) });
    await k.ok('lead', 'POST', `/outages/${o.id}/restore`, { places: [k.place('h1', { entrances: ['2'] })] });
    const again = await k.call('lead', 'POST', `/outages/${o.id}/places`, { places: [k.place('h1', { entrances: ['2'] })] });
    expect(again.body).toMatchObject({ code: 'nothing_new', message: expect.stringContaining('зарегистрируйте новое') });
    const second = await k.outage('lead', [k.place('h1', { entrances: ['2'] })]);
    expect(second.id).not.toBe(o.id);
    await k.ok('lead', 'POST', `/outages/${o.id}/terms`, { plannedEndAt: at(180) });
    await k.ok('lead', 'POST', `/outages/${second.id}/terms`, { plannedEndAt: at(180) });
    // В остальном доме повтор по-прежнему не заводится.
    const spec = { resource: 'cold_water', kind: 'emergency', reason: 'Порыв', source: { kind: 'dispatcher' }, serviceId: k.ids.a };
    expect((await k.call('lead', 'POST', '/outages', { ...spec, places: [k.place('h1', { entrances: ['3'] })] })).body.code).toBe('outage_exists');
    await done(o.id);
    await done(second.id);
  });

  it('смена срока и причины — прежнее и новое значение остаются в истории', async () => {
    const o = await k.outage('lead', [k.place('h1')], { plannedEndAt: at(60) });
    await k.ok('lead', 'POST', `/outages/${o.id}/terms`, { plannedEndAt: at(120), reason: 'Замена задвижки', note: 'Нет детали' });
    const last = (await k.ok('lead', 'GET', `/outages/${o.id}/history`)).items.at(-1);
    expect(last).toMatchObject({ action: 'terms', note: 'Нет детали' });
    expect(last.changes).toEqual(expect.arrayContaining([
      { field: 'reason', from: 'Порыв на вводе', to: 'Замена задвижки' }, expect.objectContaining({ field: 'plannedEndAt', from: o.plannedEndAt })]));
    const journal = await k.sql(`select details from audit.journal where object_id = $1`, [o.id]);
    expect(JSON.stringify(journal.rows)).not.toContain('Замена');
    await done(o.id);
  });
});

describe.skipIf(!url)('срок прошёл', () => {
  it('само не завершается; тому, кто завершает, — сигнал; новый срок его закрывает', async () => {
    const o = await k.outage('lead', [k.place('h1')], { plannedEndAt: at(60) });
    await k.sql(`update core.outages set planned_end_at = now() - interval '1 minute' where id = $1`, [o.id]);
    await runOutageChecks(k.t.appPool);
    await runOutageChecks(k.t.appPool);
    expect(await k.ok('lead', 'GET', `/outages/${o.id}`)).toMatchObject({ state: 'confirmed', active: true, overdue: true });
    const signals = () => k.sql(`select ended_at from core.signals where kind = 'outage_check' and subject_id = $1`, [o.id]);
    expect((await signals()).rows).toEqual([{ ended_at: null }]);
    await k.ok('lead', 'POST', `/outages/${o.id}/terms`, { plannedEndAt: at(120) });
    expect((await signals()).rows[0].ended_at).not.toBeNull();
    await k.sql(`update core.outages set planned_end_at = now() - interval '1 minute' where id = $1`, [o.id]);
    await runOutageChecks(k.t.appPool);
    expect((await signals()).rows).toHaveLength(2);
    await done(o.id);
    expect((await signals()).rows.every((s) => s.ended_at)).toBe(true);
  });
});

describe.skipIf(!url)('другая организация', () => {
  it('чужих отключений не видно и по номеру', async () => {
    const o = await k.outage('lead', [k.place('h1')]);
    const two = await Kit.create('Тест отключения 2');
    expect((await two.call('disp', 'GET', `/outages/${o.id}`)).status).toBe(404);
    expect((await two.ok('disp', 'GET', '/outages')).items).toEqual([]);
    await two.close();
    await done(o.id);
  });
});
