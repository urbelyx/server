// Одна это опасность или несколько, решает человек: объединить, разделить, исправить ошибку. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other = '';
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест объединение');
  other = (await k.call('admin', 'POST', '/services', { title: 'ЖЭУ другое', deliveryMode: 'manual' })).body.id;
  await k.person('duty', ['dispatcher']);
  await k.person('next', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('chiefb', ['chief'], 'chief', other);
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const BOTH = ['chief:emergency', 'duty:emergency'];
const SAME = 'Газовая служба: одна утечка, запах идёт из подвала';
/** Состав опасности, каким его сейчас показывает карточка. */
const versionOf = async (id: string): Promise<string> => (await k.call('duty', 'GET', '/signals?scope=all')).body.items
  .flatMap((s: { dangers: { id: string; version: string }[] }) => s.dangers).find((d: { id: string }) => d.id === id)?.version ?? 'нет на карточке';
const merge = async (id: string, into: string, who = 'duty', reason = SAME) =>
  k.call(who, 'POST', `/dangers/${id}/merge`, { into, version: await versionOf(id), intoVersion: await versionOf(into), reason });
const split = async (id: string, reports: string[], who = 'duty', reason = 'Это другая утечка') =>
  k.call(who, 'POST', `/dangers/${id}/split`, { reports, version: await versionOf(id), reason });
const only = async (task: string) => (await k.card(task)).dangers[0];
/** Две заявки одного дома, у каждой своя опасность и свой сигнал. */
const two = async (a = 'Пахнет газом', b = 'Пахнет газом') => {
  const h = await k.home();
  const ids = [await h.call(a), await h.call(b)] as const;
  await k.run();
  return { h, a: ids[0], b: ids[1] };
};

describe.skipIf(!url)('объединить', () => {
  it('[4-M1] две аварии — одна: обращения и история обеих целы, снимают один раз, в обеих заявках видно основание', async () => {
    const { h, a, b } = await two();
    const [da, db] = [await only(a), await only(b)];
    const res = await merge(da.id, db.id);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].dangers).toMatchObject([{ id: db.id, reports: [{ taskId: a }, { taskId: b }] }]);
    expect((await k.card(a)).id).toBe((await k.card(b)).id);
    expect((await k.dangers(a)).find((d: { id: string }) => d.id === da.id)).toMatchObject({ state: 'merged', mergedInto: db.id, basis: SAME, endedBy: { id: k.ids.duty } });
    for (const id of [a, b]) {
      const { items } = (await k.call('duty', 'GET', `/tasks/${id}/history`)).body;
      expect(items.find((x: { action: string }) => x.action === 'dangers_merged')).toMatchObject({ actorId: k.ids.duty, reason: SAME });
    }
    expect(await k.emergencies()).toEqual([]);
    expect((await k.end(b)).body.state).toBe('ended');
    expect((await k.dangers(a)).map((d: { state: string }) => d.state).sort()).toEqual(['merged', 'resolved']);
    expect(await k.emergencies()).toEqual([]);
    await h.done();
  });

  it('[4-M1] приняли одну, а объединили со второй, непринятой: принявший ведёт обе, остальное из второй аварии слышат все', async () => {
    const { h, a, b } = await two('Пахнет газом', 'Пахнет газом. Прорвало трубу, хлещет кипяток');
    await k.call('next', 'POST', `/signals/${(await k.card(a)).id}/accept`);
    const from = (await k.card(b)).dangers.find((d: { kind: string }) => d.kind === 'gas');
    expect((await merge(from.id, (await only(a)).id)).status).toBe(200);
    expect(await k.emergencies()).toEqual(expect.arrayContaining(BOTH));
    expect((await k.card(b)).dangers.map((d: { kind: string }) => d.kind)).toEqual(['gas', 'burst']);
    await h.done();
  });

});

describe.skipIf(!url)('что можно объединить', () => {
  it('[4-M2] «сообщили об опасности» оказалось газом: вид уточнён и на заявке', async () => {
    const h = await k.home();
    const [a, b] = [await h.call('Приезжайте'), await h.call('Пахнет газом')];
    await k.sql(`with d as (insert into core.dangers (org_id, kind) values ($1, 'reported') returning id)
      insert into core.danger_reports (org_id, danger_id, task_id, source) select $1, d.id, $2, 'resident' from d`, [k.orgId, a]);
    await k.sql(`update core.tasks set hazard = 'reported' where id = $1`, [a]);
    await k.run();
    expect((await merge((await only(b)).id, (await only(a)).id)).body.code).toBe('other_kind');
    expect((await merge((await only(a)).id, (await only(b)).id)).status).toBe(200);
    expect(await k.task(a)).toMatchObject({ hazard: 'gas' });
    await h.done();
  });

  it('[4-M3] нельзя: разный вид, разные дома, уже законченная, сама с собой, без причины', async () => {
    const { h, a, b } = await two('Пахнет газом', 'Прорвало трубу, хлещет кипяток');
    const far = await two();
    const [gas, burst, away] = [await only(a), await only(b), await only(far.a)];
    expect((await merge(gas.id, burst.id)).body.code).toBe('other_kind');
    expect((await merge(gas.id, away.id)).body.code).toBe('other_house');
    expect((await merge(gas.id, gas.id)).status).toBe(400);
    expect((await merge(gas.id, away.id, 'duty', ' ')).status).toBe(400);
    await k.end(far.a);
    expect((await merge(gas.id, away.id)).body.code).toBe('danger_ended');
    expect((await merge(gas.id, 'b0000000-0000-4000-8000-000000000000')).status).toBe(404);
    for (const x of [h, far.h]) await x.done();
  });
});

describe.skipIf(!url)('права по всем затронутым заявкам', () => {
  it('[4-M4] начальник своей службы не решает за чужую: ни объединить, ни разделить; чужая организация опасности не видит', async () => {
    const { h, a, b } = await two('Пахнет газом в подвале', 'Пахнет газом');
    await k.sql(`update core.tasks set service_id = $2 where id = $1`, [b, other]);
    await k.run();
    const [da, db] = [await only(a), await only(b)];
    for (const who of ['chief', 'chiefb']) expect((await merge(da.id, db.id, who)).status).toBeGreaterThanOrEqual(403);
    expect((await merge(da.id, db.id)).status).toBe(200);
    const joined = await only(b);
    for (const who of ['chief', 'chiefb']) expect((await split(joined.id, [joined.reports[0].id], who)).status).toBe(403);
    const z = await Kit.create('Чужая организация');
    await z.person('duty', ['dispatcher']);
    expect((await z.call('duty', 'POST', `/dangers/${joined.id}/split`, { reports: [joined.reports[0].id], version: joined.version, reason: 'Не наше' })).status).toBe(404);
    expect((await z.call('duty', 'POST', `/dangers/${joined.id}/merge`, { into: crypto.randomUUID(), version: joined.version, intoVersion: joined.version, reason: 'Не наше' })).status).toBe(404);
    expect((await z.call('duty', 'GET', `/tasks/${a}/dangers`)).status).toBe(404);
    await z.close();
    expect(await only(b)).toEqual(joined);
    await h.done();
  });
});

describe.skipIf(!url)('разделить', () => {
  it('[4-M5] ошибочно объединили — разделили: у второй опасности своя авария, о ней зовут всех; у обеих видно, почему', async () => {
    const { h, a, b } = await two();
    await merge((await only(a)).id, (await only(b)).id);
    await k.call('duty', 'POST', `/signals/${(await k.card(b)).id}/accept`);
    await k.run();
    const one = await only(b);
    const mine = one.reports.find((r: { taskId: string }) => r.taskId === a);
    const res = await split(one.id, [mine.id]);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(await k.emergencies()).toEqual(BOTH);
    const [ca, cb] = [await k.card(a), await k.card(b)];
    expect(ca).toMatchObject({ state: 'open', dangers: [{ kind: 'gas', reports: [{ taskId: a }] }] });
    expect(cb).toMatchObject({ state: 'accepted', dangers: [{ id: one.id, reports: [{ taskId: b }] }] });
    expect((await k.dangers(a)).find((d: { id: string }) => d.id === one.id)).toMatchObject({ state: 'parted', basis: 'Это другая утечка' });
    expect((await k.end(a)).body.state).toBe('ended');
    expect((await k.card(b)).state).toBe('accepted');
    await h.done();
  });

  it('[4-M6] одна опасность в двух местах одной заявки: разделили — авария та же, снимают по отдельности', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом в 1 подъезде и в 4 подъезде');
    await k.run();
    const [first, second] = (await k.card(id)).dangers;
    expect((await merge(first.id, second.id)).status).toBe(200);
    const one = await only(id);
    expect(one.places.sort()).toEqual(['подъезд 1', 'подъезд 4']);
    expect(one.reports).toHaveLength(2);
    const res = await split(one.id, [one.reports[0].id]);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].dangers).toHaveLength(2);
    expect(await k.emergencies()).toEqual(BOTH);
    await h.done();
  });

  it('[4-M7] нельзя: все обращения сразу, чужой номер, без причины; с одной стороны только закрытые заявки', async () => {
    const { h, a, b } = await two('Пахнет газом в подвале', 'Пахнет газом в подвале');
    await merge((await only(a)).id, (await k.card(b)).dangers.at(-1).id);
    const one = await only(b);
    const all = one.reports.map((r: { id: string }) => r.id);
    expect((await split(one.id, all)).status).toBe(400);
    expect((await split(one.id, [one.id])).body.code).toBe('new_danger');
    expect((await split(one.id, [all[0]], 'duty', '  ')).status).toBe(400);
    expect((await k.call('duty', 'POST', `/tasks/${a}/cancel`, { reason: 'Дубль' })).status).toBe(200);
    const closed = (await k.sql(`select id from core.danger_reports where danger_id = $1 and task_id = $2`, [one.id, a])).rows[0].id;
    expect((await split(one.id, [closed])).body.code).toBe('task_closed');
    await h.done();
  });
});

describe.skipIf(!url)('одновременно', () => {
  it('[4-M8] объединяют и в ту же секунду снимают: тревога не повисает и не пропадает', async () => {
    for (let i = 0; i < 6; i += 1) {
      const { h, a, b } = await two();
      const [ca, cb] = [await k.card(a), await k.card(b)];
      const [joined, over] = await Promise.all([
        merge(ca.dangers[0].id, cb.dangers[0].id),
        k.call('next', 'POST', `/signals/${ca.id}/resolve`, { dangersVersion: ca.dangersVersion, basis: 'Проверили на месте' }),
      ]);
      expect([200, 409]).toContain(joined.status);
      expect([200, 409]).toContain(over.status);
      expect([joined.status, over.status]).toContain(200);
      await k.run();
      const open = (await k.sql(`select 1 from core.dangers d join core.danger_reports r on r.danger_id = d.id and r.task_id = any($1::uuid[]) where d.ended_at is null`, [[a, b]])).rowCount;
      expect(open).toBeGreaterThan(0);
      expect((await k.card(b)).state).toBe('open');
      await h.done();
    }
  });

  it('[4-M9] двое объединяют навстречу друг другу: одна остаётся', async () => {
    for (let i = 0; i < 4; i += 1) {
      const { h, a, b } = await two();
      const [da, db] = [await only(a), await only(b)];
      const res = await Promise.all([merge(da.id, db.id), merge(db.id, da.id, 'next')]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await k.card(a)).dangers).toHaveLength(1);
      await h.done();
    }
  });
});
