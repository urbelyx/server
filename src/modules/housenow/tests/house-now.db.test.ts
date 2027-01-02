// Что происходит по адресу: заявки всех служб и отключения рядом, чужое — без сведений о жителе. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { at, Kit } from '../../../testing/outages.ts';
import { visible } from '../../../testing/visible.ts';

let k: Kit;
const FLAT = '777';
const WORDS = 'Соседка Выдуманная сверху заливает кухню';
const PHONE = '+7 900 000-77-77';

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест адрес');
  await k.person('chiefa', ['chief'], k.ids.a);
  await k.person('chiefb', ['chief'], k.ids.b);
  await k.person('chiefp', ['chief'], k.ids.power);
  await k.person('workera', ['worker'], k.ids.a, 'worker');
  await k.person('workerp', ['worker'], k.ids.power, 'worker');
  await k.person('boss', ['director']);
  k.ids.wtp = (await k.ok('admin', 'POST', '/work-types', { code: 'light', title: 'Нет света', dueMinutes: 120, serviceId: k.ids.power, overHouse: true })).id;
});
afterAll(async () => k?.close());

const now = (who: string, house = 'h1') => k.ok(who, 'GET', `/houses/${k.ids[house]}/now`);
const add = async (house: string, premise: string | null, wt = 'wt', title = WORDS) => (await k.ok('disp', 'POST', '/tasks', {
  workTypeId: k.ids[wt], title, description: WORDS, applicantPhone: PHONE, address: { text: 'ул. Выдуманная', houseId: k.ids[house], premise } })).id as string;
const seen = (r: { tasks: { id: string }[] }) => r.tasks.map((t) => t.id);
const clear = () => k.sql(`update core.tasks set status = 'closed', closed_at = now(), received_at = now() - interval '3 days' where org_id = $1`, [k.orgId]);

describe.skipIf(!url)('кто что видит', () => {
  it('диспетчеру — все службы; ЖЭУ и электрикам чужая заявка без квартиры, слов, телефона и имени', async () => {
    const water = await add('h1', FLAT);
    const light = await add('h1', FLAT, 'wtp');
    await k.ok('disp', 'POST', `/tasks/${water}/assign`, { assigneeId: k.ids.workera });
    const all = await now('disp');
    expect(all).toMatchObject({ complete: true, total: 2, outages: [], owner: { kind: 'own' } });
    expect(seen(all)).toEqual([light, water]);
    expect(all.tasks[1]).toMatchObject({ visible: true, title: WORDS, premise: FLAT, status: 'assigned', assigned: true, assigneeName: 'Тест workera', away: false, startedAt: null });
    for (const [who, mine, other] of [['chiefa', water, light], ['chiefp', light, water]] as const) {
      const r = await now(who);
      expect(r).toMatchObject({ complete: true, total: 2 });
      const of = (id: string) => r.tasks.find((t: { id: string }) => t.id === id);
      expect(of(mine)).toMatchObject({ visible: true, premise: FLAT, title: WORDS });
      expect(of(other)).toMatchObject({ visible: false, premise: null, entrance: null, assigneeName: null });
      const text = visible(of(other));
      for (const secret of [FLAT, 'Выдуманная', 'Тест', '900']) expect(text).not.toContain(secret);
    }
    const p = await now('chiefp');
    expect(p.tasks.find((t: { id: string }) => t.id === water)).toMatchObject({ title: 'Нет воды', serviceName: 'Участок А', assigned: true });
  });

  it('посторонней службе и работнику — только своё, и ответ честно неполный', async () => {
    expect(await now('chiefb')).toMatchObject({ complete: false, tasks: [], total: 0, today: null });
    const w = await now('workera');
    expect(w).toMatchObject({ complete: false, total: 1, today: null, outages: null });
    expect(w.tasks[0]).toMatchObject({ visible: true });
    expect(await now('workerp')).toMatchObject({ complete: false, total: 0 });
    expect((await now('boss')).total).toBe(2);
    expect((await k.call('hr', 'GET', `/houses/${k.ids.h1}/now`)).status).toBe(403);
    expect((await k.call('disp', 'GET', `/houses/${k.ids.a}/now`)).status).toBe(404);
  });

  it('исполнитель заболел — видно всем, причина никому', async () => {
    const { rows } = await k.sql(`insert into core.absences (org_id, person_id, kind, starts_at, ends_at)
      values ($1, $2, 'sick', now() - interval '1 hour', now() + interval '1 day') returning id`, [k.orgId, k.ids.workera]);
    for (const who of ['disp', 'chiefp']) {
      const r = await now(who);
      expect(r.tasks.map((t: { away: boolean }) => t.away)).toEqual([false, true]);
      expect(JSON.stringify(r)).not.toContain('sick');
    }
    await k.sql('delete from core.absences where id = $1', [rows[0].id]);
    await clear();
  });
});

describe.skipIf(!url)('что попадает', () => {
  it('обращения и квартиры — разные числа; закрытая сегодня считается, отменённая и вчерашняя нет', async () => {
    for (const p of ['12', 'кв. 12', 'Кв 12', '7', null]) await add('h2', p);
    const gone = await add('h2', '99');
    await k.ok('disp', 'POST', `/tasks/${gone}/cancel`, { reason: 'Записали дважды' });
    const old = await add('h2', '98');
    await k.sql(`update core.tasks set received_at = now() - interval '2 days' where id = $1`, [old]);
    const r = await now('disp', 'h2');
    expect(r.today).toEqual({ requests: 5, premises: 2 });
    expect(r.total).toBe(6);
    expect(r.tasks.at(-1).id).toBe(old);
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where org_id = $1 and house_id = $2 and status <> 'cancelled'`, [k.orgId, k.ids.h2]);
    expect(await now('disp', 'h2')).toMatchObject({ total: 0, tasks: [], today: { requests: 5, premises: 2 } });
    await clear();
  });

  it('дом записан дважды — видны заявки обеих записей; такая же улица в другом селе — нет', async () => {
    const twin = async (extra: object) => (await k.sql(
      `insert into core.houses (org_id, address, address_norm, address_tokens) select org_id, address || $2::jsonb, address_norm, address_tokens from core.houses where id = $1 returning id`,
      [k.ids.h3, JSON.stringify(extra)])).rows[0].id as string;
    k.ids.twin = await twin({});
    k.ids.village = await twin({ settlement: 'с. Придуманное' });
    const [a, b, c] = [await add('h3', '1'), await add('twin', '2'), await add('village', '3')];
    expect(seen(await now('disp', 'h3')).sort()).toEqual([a, b].sort());
    expect(seen(await now('disp', 'twin')).sort()).toEqual([a, b].sort());
    expect(seen(await now('disp', 'village'))).toEqual([c]);
    expect(await now('chiefa', 'twin')).toMatchObject({ complete: true, total: 2 });
    await k.sql(`update core.houses set merged_into = $2, active = false where id = $1`, [k.ids.twin, k.ids.h3]);
    expect(seen(await now('disp', 'twin')).sort()).toEqual([a, b].sort());
    await clear();
  });

  it('авария первой; показ сам ничего не меняет', async () => {
    const danger = await add('h4', '5', 'wt', 'Пахнет газом');
    await k.sql(`update core.tasks set hazard = 'gas' where id = $1`, [danger]);
    const later = await add('h4', '6');
    const state = () => k.sql(`select id, version, status, emergency_group, updated_at from core.tasks where org_id = $1 order by id`, [k.orgId]).then((r) => r.rows);
    const before = await state();
    const r = await now('disp', 'h4');
    expect(seen(r)).toEqual([danger, later]);
    expect(r.tasks[0]).toMatchObject({ emergency: true, emergencyConfirmed: false });
    expect(await state()).toEqual(before);
    await clear();
  });
});

describe.skipIf(!url)('отключения по адресу', () => {
  it('идёт, будет, не подтверждено; часть дома; восстановленное и чужой дом не показаны', async () => {
    const make = async (house: string, body: object, confirm = true) => {
      const o = await k.ok('lead', 'POST', '/outages', { kind: 'planned', reason: 'Проверка', serviceId: k.ids.a, source: { kind: 'dispatcher' }, places: [{ houseId: k.ids[house] }], ...body });
      return confirm ? k.ok('lead', 'POST', `/outages/${o.id}/confirm`, { expectedVersion: o.version }) : o;
    };
    await k.person('lead', ['chief'], k.ids.a);
    await k.powers('lead', null);
    await make('h1', { resource: 'electricity', plannedStartAt: at(600), plannedEndAt: at(700) });
    await make('h1', { resource: 'gas', plannedStartAt: at(-5), plannedEndAt: at(60) }, false);
    const water = await make('h1', { resource: 'cold_water', plannedStartAt: at(-60), plannedEndAt: at(60), places: [{ houseId: k.ids.h1, entrances: ['2'] }, { houseId: k.ids.h2 }] });
    const got = (await now('disp')).outages;
    expect(got.map((o: { resource: string; state: string; places: string[] }) => [o.resource, o.state, o.places])).toEqual([
      ['cold_water', 'active', ['подъезд 2']], ['gas', 'unconfirmed', []], ['electricity', 'planned', []]]);
    expect(got[0]).toMatchObject({ overdue: false });
    expect((await now('disp', 'h2')).outages).toHaveLength(1);
    expect((await now('disp', 'h4')).outages).toEqual([]);
    await k.ok('lead', 'POST', `/outages/${water.id}/restore`, { places: [{ houseId: k.ids.h1, entrances: ['2'] }], expectedVersion: water.version });
    expect((await now('disp')).outages.map((o: { resource: string }) => o.resource)).toEqual(['gas', 'electricity']);
    expect((await now('disp', 'h2')).outages[0]).toMatchObject({ resource: 'cold_water', places: [], except: [] });
    const left = (await now('disp', 'h2')).outages[0];
    await k.ok('lead', 'POST', `/outages/${left.id}/restore`, { places: [{ houseId: k.ids.h2, entrances: ['3'] }] });
    expect((await now('disp', 'h2')).outages[0]).toMatchObject({ state: 'active', places: [], except: ['подъезд 3'] });
  });
});
