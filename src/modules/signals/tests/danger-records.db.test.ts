// Каждая опасность — своя запись: номер, место, основание снятия, история (решения владельца 24.12.2026). Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { ABOUT_PEOPLE, HAZARD_ORDER } from '../../hazard/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест записи опасностей');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const BOTH = ['chief:emergency', 'duty:emergency'];
const WHY = 'Газовая служба замерила: утечки нет';
const post = (path: string, body: object = {}, who = 'duty') => k.call(who, 'POST', path, body);
const say = async (id: string, description: string) => expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { description })).status).toBe(200);

describe.skipIf(!url)('снятие по отдельности и с основанием', () => {
  it('[4-D1] без основания не снять; в истории — кто, когда, что и на каком основании', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом. Прорвало трубу, хлещет кипяток');
    await k.run();
    const c = await k.card(id);
    const gas = c.dangers.find((d: { kind: string }) => d.kind === 'gas');
    for (const body of [{}, { basis: '' }, { basis: '   ' }]) {
      expect((await post(`/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, dangers: [gas.id], ...body })).status).toBe(400);
    }
    const res = await post(`/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, dangers: [gas.id], basis: WHY });
    expect(res.body).toMatchObject({ state: 'open', dangers: [{ kind: 'burst' }] });
    const [still, was] = await k.dangers(id);
    expect(was).toMatchObject({ id: gas.id, kind: 'gas', title: 'газ', state: 'resolved', endedBy: { id: k.ids.duty }, basis: WHY, source: 'call' });
    expect(Date.parse(was.endedAt)).toBeGreaterThan(Date.parse(was.foundAt));
    expect(still).toMatchObject({ kind: 'burst', state: 'active', endedAt: null, endedBy: null, basis: null });
    const history = (await k.call('duty', 'GET', `/tasks/${id}/history`)).body.items;
    expect(history.find((x: { action: string }) => x.action === 'danger_resolved')).toMatchObject({ actorId: k.ids.duty, reason: WHY });
    // Текст основания — только в самой записи: в журнал попадают номера.
    const j = await k.sql(`select 1 from audit.journal where org_id = $1 and details::text like '%замерила%'`, [k.orgId]);
    expect(j.rowCount).toBe(0);
    await h.done();
  });

  it('[4-D2] два места в одной заявке — две опасности: сняли одну, о другой сигнал идёт', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом в 1 подъезде и в 4 подъезде');
    expect(await k.emergencies()).toEqual(BOTH);
    const c = await k.card(id);
    expect(c.dangers.map((d: { places: string[] }) => d.places)).toEqual([['подъезд 1'], ['подъезд 4']]);
    expect((await k.end(id, 'resolve', { dangers: [c.dangers[0].id] })).body).toMatchObject({ state: 'open', dangers: [{ id: c.dangers[1].id }] });
    expect(await k.task(id)).toMatchObject({ hazard: 'gas' });
    expect((await post(`/tasks/${id}/cancel`, { reason: 'Лишняя' })).body.code).toBe('emergency_active');
    expect((await k.end(id)).body.state).toBe('ended');
    expect((await k.dangers(id)).map((d: { state: string }) => d.state)).toEqual(['resolved', 'resolved']);
    await h.done();
  });

  it('[4-D2] один вид по разным заявкам дома — разные записи, пока человек не решил, что она одна', async () => {
    const h = await k.home();
    const [a, b] = [await h.call('Пахнет газом'), await h.call('Пахнет газом')];
    await k.run();
    const [ca, cb] = [await k.card(a), await k.card(b)];
    expect(ca.id).not.toBe(cb.id);
    expect((await k.end(a)).body.state).toBe('ended');
    expect(await k.task(a)).toMatchObject({ hazard: 'gas' });
    expect((await k.card(b)).state).toBe('open');
    await h.done();
  });
});

describe.skipIf(!url)('возникла снова', () => {
  it('[4-D3] после снятия — новая запись и новый сигнал, прежняя остаётся в истории', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом');
    await k.run();
    const first = await k.card(id);
    expect((await k.end(id, 'resolve', { basis: WHY })).status).toBe(200);
    await say(id, 'Пахнет газом. Снова пахнет');
    expect(await k.emergencies()).toEqual(BOTH);
    const second = await k.card(id);
    expect(second.id).not.toBe(first.id);
    expect(second.dangers[0].id).not.toBe(first.dangers[0].id);
    expect(await k.dangers(id)).toMatchObject([{ id: second.dangers[0].id, state: 'active' }, { id: first.dangers[0].id, state: 'resolved', basis: WHY }]);
    await h.done();
  });

  it('[4-D4] снимают и одновременно пишут о ней снова: либо отказ по старой карточке, либо новый сигнал — тревога не пропадает', async () => {
    for (let i = 0; i < 8; i += 1) {
      const h = await k.home();
      const id = await h.call('Пахнет газом');
      await k.run();
      const c = await k.card(id);
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const words = wait(i % 2 ? i : 0).then(() => say(id, `Пахнет газом. Опять пахнет, звоню ${i} раз`));
      const end = wait(i % 2 ? 0 : i).then(() => post(`/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis: WHY }));
      const [res] = await Promise.all([end, words]);
      expect([200, 409]).toContain(res!.status);
      await k.run();
      expect(await k.card(id)).toMatchObject({ state: 'open', dangers: [{ kind: 'gas' }] });
      await h.done();
    }
  });
});

// Договор: dangers можно не указывать, только если опасность единственная. Ядро считает их в момент снятия, а не по карточке.
describe.skipIf(!url)('снимают единственную, не называя её, а пришла вторая', () => {
  const bare = (c: { id: string; dangersVersion: string }, how: 'resolve' | 'dismiss') => post(`/signals/${c.id}/${how}`, { dangersVersion: c.dangersVersion, basis: WHY });

  it('[4-D8] вторая пришла раньше — отказ, обе живы, даже если вторая записана прежним временем', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом');
    await k.run();
    const seen = await k.card(id);
    await say(id, 'Пахнет газом. Прорвало трубу, хлещет кипяток');
    for (const how of ['resolve', 'dismiss'] as const) expect((await bare(seen, how)).body.code).toBe('new_danger');
    await k.sql(`update core.dangers d set found_at = $2::timestamptz - interval '1 minute', last_at = $2::timestamptz - interval '1 minute' from core.danger_reports r
      where r.danger_id = d.id and r.task_id = $1 and d.kind = 'burst'`, [id, seen.dangerAt]);
    for (const how of ['resolve', 'dismiss'] as const) expect((await bare(seen, how)).body.code).toBe('new_danger');
    // И по свежей карточке: их две, и какая закончилась, решает человек.
    const now = await k.card(id);
    for (const how of ['resolve', 'dismiss'] as const) expect(await bare(now, how)).toMatchObject({ status: 400, body: { code: 'choose_dangers' } });
    expect((await k.dangers(id)).map((d: { state: string }) => d.state)).toEqual(['active', 'active']);
    await h.done();
  });

  it('[4-D8] в ту же секунду — вторая жива при любом порядке', async () => {
    for (let i = 0; i < 12; i += 1) {
      const h = await k.home();
      const id = await h.call('Пахнет газом');
      await k.run();
      const c = await k.card(id);
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const words = wait(i % 2 ? i * 2 : 0).then(() => say(id, 'Пахнет газом. Прорвало трубу, хлещет кипяток'));
      const [res] = await Promise.all([wait(i % 2 ? 0 : i * 2).then(() => bare(c, i % 4 < 2 ? 'resolve' : 'dismiss')), words]);
      expect([200, 409]).toContain(res!.status);
      await k.run();
      const card = await k.card(id);
      expect(card.state).toBe('open');
      expect(card.dangers.map((d: { kind: string }) => d.kind)).toEqual(res!.status === 200 ? ['burst'] : ['gas', 'burst']);
      await h.done();
    }
  });
});

describe.skipIf(!url)('место и лишние заявки', () => {
  it('[4-D5] место не названо — тревога сразу; назвали позже — та же запись, второй раз не зовём', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом');
    expect(await k.emergencies()).toEqual(BOTH);
    const before = await k.card(id);
    expect(before.dangers[0].places).toEqual([]);
    await say(id, 'Пахнет газом. Это в 3 подъезде на 2 этаже, пахнет газом');
    expect(await k.emergencies()).toEqual([]);
    const after = await k.card(id);
    expect(after.dangers).toMatchObject([{ id: before.dangers[0].id, places: ['подъезд 3, этаж 2'] }]);
    await h.done();
  });

  it('[4-D6] дубль отменяют: опасность ведёт другая заявка, у отменённой в истории — почему; последнюю не отменить', async () => {
    const h = await k.home();
    const [a, b] = [await h.call('Пахнет газом в подвале'), await h.call('Пахнет газом в подвале')];
    await k.run();
    expect((await post(`/tasks/${a}/cancel`, { reason: 'Звонили дважды' })).status).toBe(200);
    const [kept] = await k.dangers(b);
    expect(await k.dangers(a)).toMatchObject([{ id: kept.id, state: 'active' }, { state: 'merged', mergedInto: kept.id, basis: 'Звонили дважды', endedBy: { id: k.ids.duty } }]);
    expect((await k.card(b)).dangers).toMatchObject([{ id: kept.id, reports: [{ taskId: b }] }]);
    expect((await post(`/tasks/${b}/cancel`, { reason: 'Лишняя' })).body.code).toBe('emergency_active');
    await h.done();
  });
});

describe.skipIf(!url)('справочник видов', () => {
  it('[4-D7] в базе те же виды, порядок и «о людях», что в правилах узнавания; новый вид структуры не меняет', async () => {
    const { items } = (await k.call('worker', 'GET', '/danger-kinds')).body as { items: { code: string; rank: number; aboutPeople: boolean }[] };
    expect(items.map((x) => x.code)).toEqual([...HAZARD_ORDER, 'requests']);
    expect(items.filter((x) => x.aboutPeople).map((x) => x.code)).toEqual(HAZARD_ORDER.filter((x) => ABOUT_PEOPLE.includes(x)));
    expect([...items].sort((a, b) => a.rank - b.rank)).toEqual(items);
  });
});
