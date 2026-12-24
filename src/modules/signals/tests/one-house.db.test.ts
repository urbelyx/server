// Несколько бед в одном доме (свои находки 24.12.2026): новая опасность не прячется за аварией, которую уже кто-то принял,
// а идущая тревога не начинается заново оттого, что по дому пришли ещё обращения.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест один дом');
  await k.person('duty', ['dispatcher']);
  await k.person('next', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('boss', ['director']);
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const emergencies = async (afterMin = 0) => (await k.run(afterMin)).filter((x) => x.endsWith(':emergency'));
/** Дом со своими звонками: проверки друг другу не мешают. */
const home = async () => {
  const id = (await k.sql(`insert into core.houses (org_id, address) values ($1, '{"text":"ул. Выдуманная, 21"}') returning id`, [k.orgId])).rows[0].id;
  return { call: (text: string, wt = k.ids.wt!) => k.phoneCall(text, wt, id), done: () => k.sql(`update core.tasks set status = 'closed', closed_at = now() where house_id = $1`, [id]) };
};
const signalOf = async (taskId: string) => (await k.sql(
  `select s.id, s.step, s.accepted_by, s.reports from core.signals s join core.tasks t on coalesce(t.emergency_group, t.id) = s.subject_id
   where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [taskId])).rows[0];
const accept = async (taskId: string, who = 'duty') => expect((await k.call(who, 'POST', `/signals/${(await signalOf(taskId)).id}/accept`)).status).toBe(200);

describe.skipIf(!url)('[4-S3] новая опасность не прячется за принятой аварией дома', () => {
  it('приняли «нет отопления» и работают — о газе в том же доме зовёт свой сигнал, и он поднимается', async () => {
    const h = await home();
    const cold = await h.call('Нет отопления');
    await h.call('Нет отопления');
    await h.call('Нет отопления');
    await emergencies();
    await accept(cold);
    await k.call('chief', 'POST', `/tasks/${cold}/assign`, { assigneeId: k.ids.worker });
    expect((await k.call('worker', 'POST', `/tasks/${cold}/start`)).status).toBe(200);
    const gas = await h.call('В подъезде пахнет газом');
    expect((await signalOf(cold)).accepted_by).toBe(k.ids.duty);
    expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    expect((await signalOf(gas)).id).not.toBe((await signalOf(cold)).id);
    expect(await emergencies(6)).toContain('next:emergency');
    // Ещё одно «нет отопления» — к принятой аварии, о нём узнаёт принявший; заявка о газе при этом остаётся сама по себе.
    const more = await h.call('Нет отопления');
    expect((await signalOf(more)).id).toBe((await signalOf(cold)).id);
    expect((await signalOf(gas)).id).not.toBe((await signalOf(cold)).id);
    expect((await k.card(gas)).dangers.map((d: { kind: string }) => d.kind)).toEqual(['gas']);
    await h.done();
    await k.run(7);
  });

});

describe.skipIf(!url)('[4-S3] ещё звонки о том же и о другом', () => {
  it('ещё двое о газе — одна авария о газе, а не прибавка к отоплению; человек в лифте — всегда отдельно', async () => {
    const h = await home();
    const cold = await h.call('Нет отопления');
    await h.call('Нет отопления');
    await h.call('Нет отопления');
    await emergencies();
    await accept(cold);
    const gas = [await h.call('Пахнет газом'), await h.call('Сильный запах газа'), await h.call('Пахнет газом в подвале')];
    await emergencies();
    const ids = new Set(await Promise.all(gas.map(async (id) => (await signalOf(id)).id)));
    expect(ids.size).toBe(1);
    expect(ids.has((await signalOf(cold)).id)).toBe(false);
    await accept(gas[0]!);
    // О газе в подвале принявший знает: такое же — ему. Место не назвали или застряли в лифте — новая беда для всех.
    const fourth = await h.call('Пахнет газом в подвале');
    expect(await emergencies()).toEqual(['duty:emergency']);
    expect((await signalOf(fourth)).id).toBe((await signalOf(gas[0]!)).id);
    const nowhere = await h.call('Пахнет газом');
    expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    expect((await signalOf(nowhere)).id).not.toBe((await signalOf(gas[0]!)).id);
    await accept(nowhere);
    const lift = await h.call('Застряли в лифте, не можем выйти');
    expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    const second = await h.call('Человек застрял в лифте');
    expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    expect((await signalOf(second)).id).not.toBe((await signalOf(lift)).id);
    await h.done();
    await k.run(1);
  });
});

describe.skipIf(!url)('[4-S4] идущая тревога не начинается заново', () => {
  it('ещё два звонка по дому: ступень и срок прежние, директор узнаёт вовремя', async () => {
    const h = await home();
    const gas = await h.call('Пахнет газом');
    expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    expect(await emergencies(6)).toContain('next:emergency');
    const { id } = await signalOf(gas);
    await h.call('Нет отопления');
    await h.call('Не горит свет');
    expect(await emergencies(7)).toContain('next:emergency');
    expect(await signalOf(gas)).toMatchObject({ id, step: 1, reports: 3 });
    expect(await emergencies(17)).toContain('boss:emergency');
    await h.done();
    await k.run(18);
  });

  it('принял диспетчер: он и ведёт, звонки о том же газе — ему; остальные звонки дома идут обычным порядком', async () => {
    const h = await home();
    const gas = await h.call('Пахнет газом в подвале');
    await emergencies();
    await accept(gas);
    const { id } = await signalOf(gas);
    const cold = [await h.call('Нет отопления'), await h.call('Нет отопления')];
    expect(await emergencies()).toEqual([]);
    expect(await signalOf(gas)).toMatchObject({ id, accepted_by: k.ids.duty });
    // Третье «нет отопления» — уже «возможная авария», отдельная от газа.
    cold.push(await h.call('Нет отопления'));
    expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    expect((await signalOf(cold[0]!)).id).not.toBe(id);
    const again = [await h.call('Пахнет газом в подвале'), await h.call('Пахнет газом в подвале')];
    await emergencies();
    expect((await signalOf(again[1]!))).toMatchObject({ id, accepted_by: k.ids.duty, reports: 3 });
    await h.done();
    await k.run(1);
  });

  it('у группы свой сигнал, а у новой в ней заявки он ушёл дальше: подъём не позже, чем шёл бы без группы', async () => {
    const h = await home();
    const gas = await k.phoneCall('Пахнет газом', k.ids.wt, null);
    await emergencies();
    expect(await emergencies(6)).toContain('next:emergency');
    const cold = await h.call('Нет отопления');
    await h.call('Нет отопления');
    await h.call('Нет отопления');
    await emergencies(7);
    const house = (await k.sql(`select house_id from core.tasks where id = $1`, [cold])).rows[0].house_id;
    expect((await k.call('duty', 'PATCH', `/tasks/${gas}`, { address: { houseId: house, text: 'ул. Выдуманная, 21' } })).status).toBe(200);
    expect((await signalOf(gas)).id).toBe((await signalOf(cold)).id);
    expect(await emergencies(17)).toContain('boss:emergency');
    await h.done();
    await k.run(18);
  });
});

describe.skipIf(!url)('[4-S5] группу распустили — тревога о газе продолжается', () => {
  it('остальные звонки оказались из прошлого: сигнал остаётся у заявки о газе вместе с тем, кто его принял', async () => {
    const h = await home();
    const gas = await h.call('Пахнет газом');
    const others = [await h.call('Нет отопления'), await h.call('Нет отопления')];
    await emergencies();
    await accept(gas);
    const { id } = await signalOf(gas);
    const group = (await k.sql(`select emergency_group as g from core.tasks where id = $1`, [gas])).rows[0].g;
    await k.sql(`update core.tasks set quiet = true, emergency_group = null where id = any($1::uuid[])`, [others]);
    const { withOrg } = await import('../../../db/pool.ts');
    const { recheckEmergencyGroups } = await import('../../tasks/index.ts');
    await withOrg(k.t.appPool, k.orgId, (db) => recheckEmergencyGroups(db, [group]));
    expect((await k.sql(`select emergency_group as g from core.tasks where id = $1`, [gas])).rows[0].g).toBeNull();
    expect(await emergencies()).toEqual([]);
    expect(await signalOf(gas)).toMatchObject({ id, accepted_by: k.ids.duty });
    await h.done();
  });
});

describe.skipIf(!url)('[4-S6] по принятой аварии всё сделали — новая беда того же дома зовёт заново', () => {
  it('работа сдана, а сигнал ещё не закрыли: уже следующий звонок зовёт всех, а не прячется у принявшего; ведут всё вместе', async () => {
    const h = await home();
    const cold = [await h.call('Нет отопления'), await h.call('Нет отопления'), await h.call('Нет отопления')];
    await emergencies();
    await accept(cold[0]!);
    const { id } = await signalOf(cold[0]!);
    for (const task of cold) {
      await k.call('chief', 'POST', `/tasks/${task}/assign`, { assigneeId: k.ids.worker });
      await k.call('worker', 'POST', `/tasks/${task}/start`);
      expect((await k.call('worker', 'POST', `/tasks/${task}/complete`, { note: 'Запустил' })).body.status).toBe('done');
    }
    await emergencies();
    const again = await h.call('Нет отопления');
    expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    const fresh = await signalOf(again);
    expect(fresh).toMatchObject({ step: 0, accepted_by: null, reports: 4 });
    expect(fresh.id).not.toBe(id);
    // Прежние обращения перешли к новому сигналу: беда у них одна, и снимет её человек.
    expect((await signalOf(cold[0]!)).id).toBe(fresh.id);
    expect((await k.end(again)).status).toBe(200);
    await h.done();
    await k.run(1);
  });
});
