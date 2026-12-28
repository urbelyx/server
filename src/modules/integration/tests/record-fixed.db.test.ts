// Свои находки перед четвёртым ревью: оператор внешней системы исправил запись, по которой у нас уже есть заявка. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { at, Kit } from '../../../testing/outages.ts';
import { runSignalsFor } from '../../signals/index.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест правка записи звонка');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());

type House = 'h1' | 'h2' | 'h3' | 'h4';
const NUMBER = { h1: 15, h2: 16, h3: 17, h4: 18 };
/** Адрес записи: дом внешней системы, квартира. */
const place = (h: House, premise = '7') => ({ address: { text: `ул. Выдуманная, ${NUMBER[h]}`, houseExternalId: h, premise } });
const row = async (id: string) => (await k.sql(
  `select status, hazard, service_id as service, outage_link as link, house_id as house, address, description, applicant_phone as phone, version from core.tasks where id = $1`, [id])).rows[0];
const sweep = () => runSignalsFor(k.t.appPool, k.orgId, { send: async () => ({ ok: true }) }, { warn: () => undefined });
/** Живые сигналы об аварии по этой заявке. */
const signals = async (id: string) => (await k.sql(
  `select s.id from core.signals s join core.tasks t on s.subject_id = coalesce(t.emergency_group, t.id) where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [id])).rows.map((r) => r.id as string);
const addedTo = async (id: string) => {
  const { number } = (await k.sql(`select number from core.tasks where id = $1`, [id])).rows[0];
  return (await k.sql(`select id, hazard, house_id as house, address->>'premise' as premise from core.tasks where org_id = $1 and description like $2`, [k.orgId, `Дополнение к заявке №${number}:%`])).rows;
};

describe.skipIf(!url)('в записи звонка исправили адрес', () => {
  it('[4-E1] заявка переезжает вместе со службой, прочитали ещё раз — ничего', async () => {
    const e = { externalId: 'e1' };
    const { id } = await k.phone('h3', 'капает кран', { ...e, ...place('h3') });
    expect(await row(id)).toMatchObject({ service: k.ids.a, house: k.ids.h3 });
    const r = await k.phone('h4', 'капает кран', { ...e, ...place('h4', '12') });
    expect(r.reply).toMatchObject({ updated: 1 });
    const after = await row(id);
    expect(after).toMatchObject({ service: k.ids.b, house: k.ids.h4, address: { premise: '12' } });
    expect((await k.phone('h4', 'капает кран', { ...e, ...place('h4', '12') })).reply).toMatchObject({ unchanged: 1 });
    expect((await row(id)).version).toBe(after.version);
  });

  it('[4-E1] тот же дом записали иначе — не правка', async () => {
    const e = { externalId: 'e1b' };
    const { id } = await k.phone('h3', 'капает кран', { ...e, ...place('h3') });
    const { version } = await row(id);
    await k.phone('h3', 'капает кран', { ...e, address: { text: 'г. Пример, улица Выдуманная, д. 17', houseExternalId: 'h3', premise: 'кв. 7' } });
    expect((await row(id)).version).toBe(version);
  });

  it('[4-E2] пахнет газом: сигнал уже приняли, дом исправили — о новом доме зовут новым сигналом', async () => {
    const e = { externalId: 'e2' };
    const { id } = await k.phone('h1', 'пахнет газом в подъезде', { ...e, ...place('h1') });
    await sweep();
    const [first] = await signals(id);
    await k.ok('lead', 'POST', `/signals/${first}/accept`);
    await k.phone('h2', 'пахнет газом в подъезде', { ...e, ...place('h2') });
    await sweep();
    expect((await row(id)).house).toBe(k.ids.h2);
    const now = await signals(id);
    expect(now).toHaveLength(1);
    expect(now[0]).not.toBe(first);
  });

  it('[4-E3] адрес уже исправил диспетчер — его правка остаётся, адрес записи виден в описании один раз', async () => {
    const e = { externalId: 'e3' };
    const { id } = await k.phone('h1', 'капает кран', { ...e, ...place('h1') });
    await k.ok('disp', 'PATCH', `/tasks/${id}`, { address: { houseId: k.ids.h2, text: 'ул. Выдуманная, 16', premise: '3' } });
    await k.phone('h1', 'капает кран', { ...e, ...place('h1') });
    expect(await row(id)).toMatchObject({ house: k.ids.h2, description: 'капает кран' });
    await k.phone('h2', 'капает кран', { ...e, ...place('h2', '3') });
    expect(await row(id)).toMatchObject({ house: k.ids.h2, description: 'капает кран' });
    for (let i = 0; i < 2; i += 1) await k.phone('h3', 'капает кран', { ...e, ...place('h3', '9') });
    expect(await row(id)).toMatchObject({ house: k.ids.h2, description: 'капает кран\nВ записи звонка исправлен адрес: ул. Выдуманная, 17, кв. 9' });
  });
});

describe.skipIf(!url)('в записи звонка исправили адрес, а заявка уже закрыта', () => {
  it('[4-E4] заявка закрыта: другой дом и в записи опасность — одна новая заявка по новому адресу; без опасности или уже без работы — нет', async () => {
    const e = { externalId: 'e4' };
    const { id } = await k.phone('h1', 'пахнет газом', { ...e, ...place('h1') });
    await sweep();
    const [signal] = await signals(id);
    const card = (await k.ok('lead', 'GET', '/signals?scope=all')).items.find((x: { id: string }) => x.id === signal);
    await k.ok('lead', 'POST', `/signals/${card.id}/dismiss`, { dangersVersion: card.dangersVersion, basis: 'Проверили на месте' });
    await k.ok('disp', 'POST', `/tasks/${id}/cancel`, { reason: 'По адресу всё в порядке' });
    await k.phone('h1', 'пахнет газом', { ...e, ...place('h1', '8') });
    await k.phone('h2', 'пахнет газом', { ...e, ...place('h2'), state: 'finished' });
    expect(await addedTo(id)).toEqual([]);
    for (let i = 0; i < 2; i += 1) await k.phone('h2', 'пахнет газом', { ...e, ...place('h2') });
    expect(await addedTo(id)).toEqual([{ id: expect.any(String), hazard: 'gas', house: k.ids.h2, premise: '7' }]);
    await k.phone('h4', 'пахнет газом', { ...e, ...place('h4') });
    expect(await addedTo(id)).toEqual([{ id: expect.any(String), hazard: 'gas', house: k.ids.h4, premise: '7' }]);

    const calm = await k.phone('h1', 'капает кран', { externalId: 'e4b', ...place('h1') });
    await k.ok('disp', 'POST', `/tasks/${calm.id}/cancel`, { reason: 'Дубль' });
    await k.phone('h2', 'капает кран', { externalId: 'e4b', ...place('h2') });
    expect(await addedTo(calm.id)).toEqual([]);
    await k.phone('h2', 'капает кран, пахнет газом', { externalId: 'e4b', ...place('h2') });
    expect(await addedTo(calm.id)).toEqual([{ id: expect.any(String), hazard: 'gas', house: k.ids.h2, premise: '7' }]);
  });

  it('[4-E5] закрыто отключением, а дом другой, и там отключения не было — снова в работе; в том же отключении остаётся закрытым', async () => {
    const o = await k.outage('lead', [k.place('h1'), k.place('h2')]);
    const [stays, goes] = [await k.phone('h1', 'нет холодной воды', { externalId: 'e5a', ...place('h1') }), await k.phone('h1', 'нет холодной воды', { externalId: 'e5b', ...place('h1') })];
    const linked = await k.ok('lead', 'POST', `/outages/${o.id}/tasks`, { taskIds: [stays.id, goes.id] });
    expect(linked.items.map((i: { linked: boolean }) => i.linked)).toEqual([true, true]);
    await k.phone('h2', 'нет холодной воды', { externalId: 'e5a', ...place('h2') });
    await k.phone('h4', 'нет холодной воды', { externalId: 'e5b', ...place('h4') });
    expect(await row(stays.id)).toMatchObject({ status: 'closed', link: 'linked', house: k.ids.h2 });
    expect(await row(goes.id)).toMatchObject({ status: 'new', link: null, house: k.ids.h4, service: k.ids.b });
    await k.ok('lead', 'POST', `/outages/${o.id}/restore`, {});
  });
});

describe.skipIf(!url)('в записи звонка исправили остальное', () => {
  it('[4-E6] телефон — новый; стёрли — остаётся прежний', async () => {
    const e = { externalId: 'e6', ...place('h1') };
    const { id } = await k.phone('h1', 'капает кран', { ...e, applicantPhone: '+70000000001' });
    const { version } = await row(id);
    await k.phone('h1', 'капает кран', { ...e, applicantPhone: '+70000000002' });
    await k.phone('h1', 'капает кран', { ...e, applicantPhone: null });
    expect(await row(id)).toMatchObject({ phone: '+70000000002', version });
  });

  it('[4-E7] сменили тему на опасную, текст прежний — авария один раз; вид работ прежний', async () => {
    const e = { externalId: 'e7', ...place('h1') };
    const { id } = await k.phone('h1', 'нужен мастер', e);
    for (let i = 0; i < 2; i += 1) await k.phone('h1', 'нужен мастер', { ...e, topicCode: 'ГАЗ', topicText: 'Запах газа' });
    expect(await row(id)).toMatchObject({ hazard: 'gas', description: 'нужен мастер\nТема: Запах газа' });
    const named = await k.sql(`select count(*)::int as n from audit.journal where object_id = $1 and details ? 'hazard'`, [id]);
    expect(named.rows[0].n).toBe(1);
    await k.phone('h1', 'нужен мастер', { externalId: 'e7b', ...place('h1') });
    await k.phone('h1', 'нужен мастер', { externalId: 'e7b', ...place('h1'), topicCode: 'ОТОП', topicText: 'Отопление' });
    expect((await k.sql(`select count(*)::int as n from core.tasks where org_id = $1 and description like '%Отопление%'`, [k.orgId])).rows[0].n).toBe(0);
  });

  it('[4-E8] запись правит оператор, а заявку в ту же секунду диспетчер — проходят обе правки', async () => {
    for (let i = 0; i < 12; i += 1) {
      const e = { externalId: `e8-${i}`, ...place('h1') };
      const { id } = await k.phone('h1', 'капает кран', e);
      const [, edit] = await Promise.all([
        k.phone('h1', `капает кран, код ${i}`, { ...e, externalDueAt: at(60 + i) }),
        k.call('disp', 'PATCH', `/tasks/${id}`, { description: 'Капает кран на кухне' }),
      ]);
      expect(edit.status).toBe(200);
      expect((await k.sql(`select details ? 'sourceText' as ok from audit.journal where object_id = $1 and action = 'tasks.edit' and details ? 'sourceText'`, [id])).rowCount).toBe(1);
    }
  }, 60_000);
});

describe.skipIf(!url)('в записи звонка дописали, что стало хуже', () => {
  it.each(['пахнет газом в подвале, еле дышим', 'пахнет газом в подвале. Слесарь перестал дышать'])('[5-W3] принятый сигнал снова зовёт всех: %s', async (text) => {
    const e = { externalId: `w3-${text.length}` };
    const { id } = await k.phone('h3', 'пахнет газом в подвале', { ...e, ...place('h3') });
    await sweep();
    const [signal] = await signals(id);
    await k.ok('lead', 'POST', `/signals/${signal}/accept`);
    const taken = async () => (await k.sql(`select accepted_by as by from core.signals where id = $1`, [signal])).rows[0].by;
    await k.phone('h3', text, { ...e, ...place('h3') });
    await sweep();
    expect(await taken()).toBeNull();
    // Прочитали ту же запись ещё раз — уже не новость.
    await k.ok('lead', 'POST', `/signals/${signal}/accept`);
    await k.phone('h3', text, { ...e, ...place('h3') });
    await sweep();
    expect(await taken()).not.toBeNull();
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [id]);
  });
});

describe.skipIf(!url)('правку записи прервало встречное действие', () => {
  it('[5-F2] сигнал аварии дома в тот же миг завела фоновая проверка: пачка повторяется сама, ни одна запись не отклонена', async () => {
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where org_id = $1 and status not in ('closed', 'cancelled')`, [k.orgId]);
    await sweep();
    const flat = (n: string, h: House, text = 'капает кран') => k.phone(h, text, { externalId: n, ...place(h) });
    const { id: gas } = await flat('f2-gas', 'h1', 'пахнет газом');
    await sweep();
    expect(await signals(gas)).toHaveLength(1);
    // В другом доме уже авария, а сигнала о ней ещё нет: его заводит фоновая проверка («сосед»), и тут запись о газе исправляют на этот дом.
    const [first] = [await flat('f2-1', 'h4'), await flat('f2-2', 'h4'), await flat('f2-3', 'h4')];
    const item = (n: string, h: House, text: string) => ({ externalId: n, receivedAt: at(-1), topicCode: 'ВОДА', topicText: 'Вода', text, applicantPhone: null, state: 'transferred', ...place(h) });
    const waits = async () => (await k.sql(`select 1 from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`)).rowCount;
    const other = await k.t.admin.connect();
    let push;
    let clash;
    try {
      await other.query('begin');
      await other.query(`insert into core.signals (org_id, kind, subject_id, task_id, service_id, opened_at, next_at)
        select org_id, 'emergency', emergency_group, id, service_id, now(), now() + interval '5 minutes' from core.tasks where id = $1 and emergency_group is not null`, [first!.id]);
      push = k.agent('/integration/calls', [item('f2-new', 'h3', 'течёт труба'), item('f2-gas', 'h4', 'пахнет газом')]);
      for (let i = 0; i < 200 && !(await waits()); i += 1) await new Promise((r) => setTimeout(r, 10));
      clash = await waits();
    } finally {
      await other.query('commit');
      other.release();
    }
    expect(clash).toBe(1);
    expect((await push).body).toMatchObject({ created: 1, updated: 1, rejected: [] });
    expect((await row(gas)).house).toBe(k.ids.h4);
    await sweep();
    expect(await signals(gas)).toHaveLength(1);
  });
});
