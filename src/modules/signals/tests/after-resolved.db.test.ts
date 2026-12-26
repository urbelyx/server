// После «Авария устранена» заявка больше не авария, а оставшийся ремонт идёт обычной заявкой. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { runHandovers } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other: string;
let partnerId: string;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест после устранения');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
  other = (await k.call('admin', 'POST', '/services', { title: 'Соседняя служба', deliveryMode: 'manual' })).body.id;
  await k.person('chief2', ['chief'], 'chief', other);
  partnerId = (await k.call('admin', 'POST', '/partners', { title: 'УК «Пример»', kinds: ['management'], phone: '0-00-02', contactChecked: true })).body.id;
  const agreement = { partnerId, performer: 'partner', houses: 'partner', basis: 'Выдуманный договор', validFrom: '2026-01-01', referralAllowed: true };
  expect((await k.call('admin', 'POST', '/agreements', agreement)).status).toBe(201);
});
afterAll(async () => k?.close());

let homes = 700;
const home = () => k.home(`ул. Выдуманная, ${++homes}`);
const list = async (query: string, who = 'duty') => {
  const res = await k.call(who, 'GET', `/tasks?${query}`);
  expect(res.status).toBe(200);
  return res.body as { items: { id: string; emergency: boolean }[]; nextCursor: string | null };
};
const listed = async (id: string, who = 'duty') => (await list('emergency=true&limit=200', who)).items.some((x) => x.id === id);
const counted = async () => (await k.call('duty', 'GET', '/tasks/counts')).body.emergency as number;
const now = async (id: string) => (await k.task(id)).emergency as boolean;
/** Как заявку видно везде сразу: карточка, список аварий, список работника службы, «Что сейчас по дому». */
const seen = async (id: string, houseId: string) => {
  const house = JSON.stringify((await k.call('duty', 'GET', `/houses/${houseId}/now`)).body);
  return [await now(id), await listed(id), await listed(id, 'chief'), house.includes('"emergency":true')];
};
const ok = async (who: string, path: string, body: object = {}) => {
  const res = await k.call(who, 'POST', path, body);
  expect([path, res.status, res.body.code]).toEqual([path, 200, undefined]);
  return res.body;
};
const minutesToAnswer = async (id: string) => Number((await k.sql(
  `select round(extract(epoch from respond_by - requested_at) / 60) as m from core.task_handovers where task_id = $1 order by requested_at desc limit 1`, [id])).rows[0].m);

describe.skipIf(!url)('заявка после «Авария устранена»', () => {
  it('уходит из аварий всюду, а пометки остаются историей; назвали опасность снова — опять авария', async () => {
    const h = await home();
    const id = await h.call('Пахнет газом');
    const before = await counted();
    expect(await seen(id, h.id)).toEqual([true, true, true, true]);
    await k.run();
    expect((await k.end(id)).status).toBe(200);
    expect(await seen(id, h.id)).toEqual([false, false, false, false]);
    expect(await counted()).toBe(before - 1);
    expect(await k.task(id)).toMatchObject({ hazard: 'gas', status: 'new' });
    await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Пахнет газом. Снова пахнет газом, сильнее, и вода хлещет' });
    expect(await seen(id, h.id)).toEqual([true, true, true, true]);
    await k.run();
    await k.end(id);
    expect(await now(id)).toBe(false);
  });

  it('несколько опасностей: сняли одну — авария остаётся, сняли последнюю — закончилась', async () => {
    const h = await home();
    const id = await h.call('Прорвало трубу, хлещет кипяток. Пахнет газом');
    await k.run();
    expect((await k.end(id, 'resolve', { kinds: ['gas'] })).status).toBe(200);
    expect(await seen(id, h.id)).toEqual([true, true, true, true]);
    expect((await k.end(id)).status).toBe(200);
    expect(await seen(id, h.id)).toEqual([false, false, false, false]);
  });

  it('несколько обращений по дому: устранили — ни одно больше не авария', async () => {
    const h = await home();
    const ids = [await h.call('Батареи холодные'), await h.call('Батареи холодные'), await h.call('Батареи холодные')];
    await k.run();
    expect(await Promise.all(ids.map(now))).toEqual([true, true, true]);
    await k.end(ids[0]!);
    expect(await Promise.all(ids.map(now))).toEqual([false, false, false]);
    expect((await k.task(ids[1]!)).emergencyGroup).toBeTruthy();
  });

});

describe.skipIf(!url)('аварии без «Авария устранена» и порядок списка', () => {
  it('пометка от прежней версии без записи об опасности: аварией остаётся, пока заявка открыта', async () => {
    const h = await home();
    const id = await h.call('Течёт кран');
    await k.sql(`update core.tasks set emergency_group = gen_random_uuid() where id = $1`, [id]);
    expect(await now(id)).toBe(true);
    await h.done();
    expect(await now(id)).toBe(false);
  });

  it('«Не авария» убирает так же', async () => {
    const h = await home();
    const id = await h.call('Пахнет газом');
    await k.run();
    await k.end(id, 'dismiss');
    expect(await seen(id, h.id)).toEqual([false, false, false, false]);
  });

  it('порядок по сроку: идущая авария впереди, устранённая — среди обычных; листание никого не теряет и не повторяет', async () => {
    const [a, b, c] = [await home(), await home(), await home()];
    const plain = await a.call('Течёт кран');
    const over = await b.call('Пахнет газом');
    const live = await c.call('Пахнет газом');
    await k.run();
    await k.end(over);
    await k.sql(`update core.tasks set due_at = date_trunc('milliseconds', now()) + interval '1 hour' where id = $1`, [plain]);
    await k.sql(`update core.tasks set due_at = date_trunc('milliseconds', now()) + interval '2 hours' where id = $1`, [over]);
    await k.sql(`update core.tasks set due_at = date_trunc('milliseconds', now()) + interval '3 hours' where id = $1`, [live]);
    const got: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list(`sort=due&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      got.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(got).size).toBe(got.length);
    expect(got.length).toBe((await list('sort=due&limit=200')).items.length);
    expect([live, plain, over].map((id) => got.indexOf(id)).every((x, i, all) => x >= 0 && (i === 0 || x > all[i - 1]!))).toBe(true);
  });
});

describe.skipIf(!url)('оставшийся ремонт', () => {
  it('назначили, начали, сдали, приняли — как обычную; срок исполнения прежний', async () => {
    const h = await home();
    const id = await h.call('Пахнет газом');
    const due = (await k.task(id)).dueAt;
    await k.run();
    await k.end(id);
    await ok('chief', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    expect((await list('emergency=true&limit=200', 'worker')).items.map((x) => x.id)).not.toContain(id);
    await ok('worker', `/tasks/${id}/start`);
    await ok('worker', `/tasks/${id}/complete`);
    expect(await k.task(id)).toMatchObject({ status: 'done', emergency: false, dueAt: due });
    expect(await ok('chief', `/tasks/${id}/confirm`)).toMatchObject({ status: 'closed', emergency: false });
  });

  it('передача той же заявки другой службе: пока авария — ответ за 10 минут, после — обычный срок', async () => {
    const [x, y] = [await home(), await home()];
    const live = await x.call('Пахнет газом');
    const over = await y.call('Пахнет газом');
    await k.run();
    await k.end(over);
    const give = (id: string) => k.call('chief', 'POST', `/tasks/${id}/handovers`, { serviceId: other, reason: 'Нужен их сварщик' });
    for (const id of [live, over]) expect((await give(id)).status).toBeLessThan(300);
    expect([await minutesToAnswer(live), await minutesToAnswer(over)]).toEqual([10, 30]);
    await runHandovers(k.t.appPool);
    expect([await minutesToAnswer(live), await minutesToAnswer(over)]).toEqual([10, 30]);
    const inbox = JSON.stringify((await k.call('chief2', 'GET', '/handovers')).body);
    expect(inbox).toContain(over);
    const shown = (await k.call('chief2', 'GET', '/handovers')).body.items as { task: { id: string; emergency: boolean } }[];
    expect(shown.filter((i) => [live, over].includes(i.task.id)).map((i) => [i.task.id === live, i.task.emergency]).sort()).toEqual([[false, false], [true, true]]);
  });

  it('дом другой организации: пока авария — не передать, после — можно', async () => {
    const h = await home();
    expect((await k.call('duty', 'POST', `/houses/${h.id}/owner`, { kind: 'partner', partnerId, basis: 'Проверено по договору' })).body).toMatchObject({ kind: 'foreign' });
    const id = await h.call('Пахнет газом');
    await k.run();
    const pass = () => k.call('duty', 'POST', `/tasks/${id}/referral`, { kind: 'passed', partnerId, acceptedBy: 'Выдуманный' });
    expect((await pass()).body.code).toBe('emergency_task');
    await k.end(id);
    expect((await pass()).status).toBe(200);
  });
});
