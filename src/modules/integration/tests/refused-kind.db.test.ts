// Непринятая запись о плановых работах или об известном отключении: те же правила, что у принятой. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { at, Kit } from '../../../testing/outages.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест вида непринятой записи');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());

const PLANNED = 'Плановое отключение холодной воды, ремонт насоса';
/** Форма записи не та. */
const BAD = { externalStateCode: { a: 1 } };
const item = (externalId: string, house: string, text: string, extra: object = {}) => ({
  externalId, receivedAt: at(-5), topicCode: 'ВОДА', topicText: 'Вода', text, applicantPhone: '+70000000000',
  address: { text: 'ул. Выдуманная', houseExternalId: house, premise: '7' }, state: 'transferred', ...extra,
});
const push = async (...items: object[]) => (await k.agent('/integration/calls', items)).body;
const tasksAt = async (house: 'h1' | 'h2' | 'h3' | 'h4') => (await k.sql(
  `select id, emergency_group as "group", outage_link as link, attention_reason as reason, hazard, status from core.tasks where house_id = $1 order by received_at, number`, [k.ids[house]])).rows;
const notice = async (id: string) => (await k.sql(
  `select n.text, n.house_id as house from integration.calls c join core.house_notices n on n.id = c.notice_id where c.org_id = $1 and c.external_id = $2`, [k.orgId, id])).rows[0];

describe.skipIf(!url)('непринятая запись о плановых работах', () => {
  it('черновик оповещения: ни заявок, ни «возможной аварии», и к двум жалобам она не прибавляется', async () => {
    const body = await push(...[1, 2, 3].map((n) => item(`p${n}`, 'h1', PLANNED, BAD)));
    expect(body.rejected).toHaveLength(3);
    expect(await tasksAt('h1')).toEqual([]);
    expect(await notice('p1')).toEqual({ text: PLANNED, house: k.ids.h1 });
    await push(item('p4', 'h1', 'течет кран на кухне'), item('p5', 'h1', 'течет кран в ванной'), item('p6', 'h1', PLANNED, BAD));
    expect((await tasksAt('h1')).map((t) => t.group)).toEqual([null, null]);
  });

  it('принятая запись, которую исправили неудачно, остаётся оповещением; длинный текст его не роняет', async () => {
    await push(item('p7', 'h1', PLANNED));
    await push(item('p7', 'h1', `${PLANNED}. ${'Подробности работ. '.repeat(150)}`, BAD));
    expect((await notice('p7')).text).toMatch(/Дальше в записи звонка\.$/);
    expect(await tasksAt('h1')).toHaveLength(2);
  });

  it('названа опасность — это заявка, и людей она зовёт', async () => {
    await push(item('p8', 'h4', `${PLANNED}, пахнет газом`, BAD));
    expect(await tasksAt('h4')).toMatchObject([{ hazard: 'gas', reason: 'unknown_topic' }]);
  });
});

describe.skipIf(!url)('короткая заявка и пометка', () => {
  it('квартира и подъезд — в своих полях адреса, а не в строке', async () => {
    await push(item('a1', 'h4', 'капает кран', { ...BAD, address: { text: 'ул. Выдуманная, 18', premise: '2', entrance: '1' } }));
    const { id } = (await tasksAt('h4')).at(-1);
    expect((await k.task(id)).address).toEqual({ text: 'ул. Выдуманная, 18', houseId: k.ids.h4, premise: '2', entrance: '1' });
  });

  it('работу приняли — пометка «сверьте с записью» на закрытой заявке не остаётся', async () => {
    await k.person('worker', ['worker'], k.ids.b, 'worker');
    await k.person('chief', ['chief'], k.ids.b);
    // Прежние обращения этого дома в счёт «возможной аварии» здесь не нужны.
    await k.sql(`update core.tasks set received_at = received_at - interval '1 day' where house_id = $1`, [k.ids.h4]);
    const { id } = await k.phone('h4', 'капает смеситель', { externalId: 'a2' });
    await k.ok('disp', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await push(item('a2', 'h4', 'капает смеситель и душ', BAD));
    expect(await k.task(id)).toMatchObject({ needsAttention: true, attentionReason: 'call_mismatch' });
    await k.ok('worker', 'POST', `/tasks/${id}/start`, {});
    await k.ok('worker', 'POST', `/tasks/${id}/complete`, { note: 'Сделано' });
    expect(await k.ok('chief', 'POST', `/tasks/${id}/confirm`, {})).toMatchObject({ status: 'closed', needsAttention: false, attentionReason: null });
  });
});

describe.skipIf(!url)('непринятая запись об известном отключении', () => {
  it('ждёт проверки связи, в «возможную аварию» не считается; диспетчер подтверждает связь или направляет на ремонт', async () => {
    const o = await k.outage('lead', [k.place('h2')]);
    await push(...[1, 2, 3].map((n) => item(`o${n}`, 'h2', 'нет холодной воды', BAD)));
    const list = await tasksAt('h2');
    expect(list).toHaveLength(3);
    for (const t of list) expect(t).toMatchObject({ group: null, link: 'check', reason: 'outage_check', status: 'new' });
    const linked = await k.ok('disp', 'POST', `/outages/${o.id}/tasks`, { taskIds: [list[0].id], note: 'Сверено с записью', expectedVersion: (await k.task(list[0].id)).version });
    expect(linked.items[0].linked, JSON.stringify(linked)).toBe(true);
    await k.ok('disp', 'POST', `/tasks/${list[1].id}/outage-repair`, {});
    expect(await tasksAt('h2')).toMatchObject([{ status: 'closed', link: 'linked' }, { link: null, reason: 'unknown_topic' }, { link: 'check' }]);
  });

  it('другой ресурс, своя поломка и опасность — обычный порядок', async () => {
    await k.outage('lead', [k.place('h3')]);
    await push(item('o4', 'h3', 'нет отопления', BAD), item('o5', 'h3', 'течет кран, нет холодной воды только у нас', BAD), item('o6', 'h3', 'нет холодной воды, искрит щиток', BAD));
    const list = await tasksAt('h3');
    expect(list.map((t) => t.link)).toEqual([null, null, null]);
    expect(list.filter((t) => t.hazard)).toHaveLength(1);
  });
});
