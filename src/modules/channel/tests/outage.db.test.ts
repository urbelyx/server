// Житель пишет боту во время отключения (решение владельца 23.12) — от сообщения до задачи. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { at, Kit } from '../../../testing/outages.ts';
import { Resident } from '../../../testing/resident.ts';
import { notifyStatuses } from '../service/notify.ts';

let k: Kit;
let bot = '';
let water: { id: string };
const notify = () => withOrg(k.t.appPool, k.orgId, (db) => notifyStatuses(db, k.orgId));

const resident = () => new Resident(k, bot);

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест бота при отключении');
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'no_water', workTypeId: k.ids.wt }] });
  water = await k.outage('lead', [k.place('h1')]);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('житель и отключение', () => {
  it('во всём доме: обращения каждого жителя сохранены отдельно и связаны, ремонтной заявки нет', async () => {
    const people = [resident(), resident(), resident(), resident()];
    for (const p of people) {
      const first = await p.text('Выдуманная 15 кв 7, нет холодной воды, когда включат?');
      expect(first).toContain('Причина: Порыв на вводе. Срок восстановления пока не сообщили');
      expect(await p.press('out:house')).toContain('связал с этим отключением');
      expect(await p.tasks()).toEqual([expect.objectContaining({
        status: 'closed', resolution: 'outage', emergencyGroup: null, assigneeId: null, outage: expect.objectContaining({ id: water.id, link: 'linked' }),
      })]);
    }
    expect((await k.ok('lead', 'GET', `/outages/${water.id}`)).reports).toEqual({ check: 0, linked: 4 });
    // О связи бот уже сказал: отдельного «закрыта» не приходит.
    await notify();
    expect(await people[0]!.read()).toBe('');
    expect(await people[0]!.press('my')).toContain('связана с отключением');
  });

  it('диспетчер направил на ремонт — житель узнаёт о ходе работ как обычно', async () => {
    const p = resident();
    await p.text('Выдуманная 15 кв 9, нет воды во всем доме');
    const [task] = await p.tasks();
    await k.ok('disp', 'POST', `/tasks/${task.id}/outage-repair`, {});
    await k.sql(`update core.tasks set status = 'in_progress', assignee_id = $2 where id = $1`, [task.id, k.ids.disp]);
    await notify();
    expect(await p.read()).toContain('взята в работу');
  });

  it('только у меня — обычная заявка с пояснением для диспетчера', async () => {
    const p = resident();
    await p.text('Выдуманная 15 кв 8, нет воды');
    await p.press('out:own');
    await p.finish();
    const [task] = await p.tasks();
    expect(task).toMatchObject({ status: 'new', outage: null });
    expect(task.description).toContain('так только у него');
  });
});

describe.skipIf(!url)('вместе с ответом об отключении житель назвал опасность или поломку', () => {
  it('у соседей тоже нет, и кран течёт — заявка не закрыта', async () => {
    const p = resident();
    expect(await p.text('Выдуманная 15 кв 5, нет воды')).toContain('во всём доме или только у вас');
    expect(await p.text('у соседей тоже нет, и кран течёт')).not.toContain('связал с этим отключением');
    await p.finish();
    const [task] = await p.tasks();
    expect(task).toMatchObject({ status: 'new', outage: null, hazard: null });
  });

  it('во всём доме, и пахнет газом — заявка сразу, с адресом, к отключению не привязана', async () => {
    const p = resident();
    await p.text('Выдуманная 15 кв 5, нет воды');
    expect(await p.text('во всём доме, и пахнет газом')).not.toContain('связал с этим отключением');
    const [task, ...more] = await p.tasks();
    expect(more).toEqual([]);
    expect(task).toMatchObject({ status: 'new', outage: null, hazard: 'gas', address: { houseId: k.ids.h1, premise: '5' } });
    await p.contact();
    expect(await p.tasks()).toEqual([expect.objectContaining({ id: task.id, status: 'new', outage: null, hazard: 'gas', applicantPhone: '+79000000000' })]);
  });
});

describe.skipIf(!url)('отключение меняется по ходу разговора', () => {
  it('срок прошёл — задача ждёт решения диспетчера', async () => {
    await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [water.id]);
    const p = resident();
    expect(await p.text('Выдуманная 15 кв 3, нет воды')).toContain('срок восстановления уже прошёл');
    await p.finish();
    expect(await p.tasks()).toEqual([expect.objectContaining({ status: 'new', attentionReason: 'outage_overdue', outage: expect.objectContaining({ link: 'check' }) })]);
    await k.ok('lead', 'POST', `/outages/${water.id}/terms`, { plannedEndAt: at(120) });
  });

  it('к ждущей проверки заявке житель дописал про газ — связь снята, аварийный порядок, отключением не закрыть', async () => {
    await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [water.id]);
    const p = resident();
    await p.text('Выдуманная 15 кв 5, нет воды');
    await p.finish();
    const add = `add:${(await p.tasks())[0].number}`;
    await p.press(add);
    expect(await p.text('Когда починят?')).toContain('Добав');
    expect((await p.tasks())[0]).toMatchObject({ outage: { link: 'check' }, hazard: null });
    await p.press(add);
    await p.text('В подъезде пахнет газом');
    const [task] = await p.tasks();
    expect(task).toMatchObject({ status: 'new', hazard: 'gas', outage: null, attentionReason: null });
    const r = await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [task.id], note: 'Воду дали', expectedVersion: task.version });
    expect(r.items).toMatchObject([{ linked: false, code: 'hazard_open' }]);
    await k.ok('lead', 'POST', `/outages/${water.id}/terms`, { plannedEndAt: at(120) });
  });

  it('отключение подтвердили, пока житель оформлял заявку, — она уходит на проверку, а после подтверждения житель узнаёт', async () => {
    const p = resident();
    expect(await p.text('Выдуманная 16 кв 3, нет воды')).toContain('телефон');
    await p.contact();
    await p.press('hz:no');
    const o = await k.outage('lead', [k.place('h2')]);
    await p.press('send');
    const [task] = await p.tasks();
    expect(task).toMatchObject({ attentionReason: 'outage_check', outage: { id: o.id, link: 'check' } });
    await k.ok('disp', 'POST', `/outages/${o.id}/tasks`, { taskIds: [task.id] });
    await notify();
    expect(await p.read()).toContain('связано с отключением по вашему адресу');
  });

  it('восстановили — новая жалоба снова обычная заявка', async () => {
    await k.ok('lead', 'POST', `/outages/${water.id}/restore`, {});
    const p = resident();
    expect(await p.text('Выдуманная 15 кв 4, нет воды')).not.toContain('отключение');
    await p.finish();
    expect(await p.tasks()).toEqual([expect.objectContaining({ status: 'new', outage: null })]);
  });
});

describe.skipIf(!url)('дом другой организации', () => {
  it('сначала причина отключения; «только у меня» — контакты; срок прошёл — диспетчеру, а не контакты', async () => {
    await k.foreignHouse('h4');
    const o = await k.outage('lead', [k.place('h4')]);
    const [house, own, late] = [resident(), resident(), resident()];
    expect(await house.text('Выдуманная 18 кв 1, нет воды')).toContain('Порыв на вводе');
    expect(await house.press('out:house')).toContain('связал с этим отключением');
    expect(await own.text('Выдуманная 18 кв 2, нет воды')).toContain('Порыв на вводе');
    expect(`${await own.press('out:own')}${await own.press('hz:no')}`).toContain('0-00-02');
    expect(await own.tasks()).toEqual([expect.objectContaining({ status: 'closed', resolution: 'contacts_given', outage: null })]);
    await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [o.id]);
    expect(await late.text('Выдуманная 18 кв 3, нет воды')).toContain('срок восстановления уже прошёл');
    await late.finish();
    expect(await late.tasks()).toEqual([expect.objectContaining({
      status: 'new', attentionReason: 'foreign_house', outage: expect.objectContaining({ link: 'check' }),
    })]);
  });
});
