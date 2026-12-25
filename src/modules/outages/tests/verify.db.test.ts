// Строгий порядок связи с отключением (ревью Codex и решение владельца 23.12): дом, время, ресурс и зона должны совпасть. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/outages.ts';
import { runSignalsFor } from '../../signals/index.ts';

let k: Kit;
let water: { id: string };
let porch: { id: string };
interface Item { linked: boolean; code?: string; message?: string }
const link = async (ids: string[], note?: string, outage = water): Promise<Item[]> =>
  (await k.ok('disp', 'POST', `/outages/${outage.id}/tasks`, { taskIds: ids, ...(note ? { note, expectedVersion: (await k.task(ids[0]!)).version } : {}) })).items;
const edit = (id: string, body: object) => k.ok('disp', 'PATCH', `/tasks/${id}`, body);
const text = { h1: 'ул. Выдуманная, 15', h2: 'ул. Выдуманная, 16', h3: 'ул. Выдуманная, 17', h4: 'ул. Выдуманная, 18' };
const address = (h: keyof typeof text, extra: object = {}) => ({ address: { houseId: k.ids[h], text: text[h], premise: '7', ...extra } });
const signals = async (id: string) => {
  await runSignalsFor(k.t.appPool, k.orgId, { send: async () => ({ ok: true }) } as never, { warn: () => undefined } as never);
  return (await k.sql(`select id, ended_at is null as open from core.signals where kind = 'emergency' and subject_id = $1`, [id])).rows as { id: string; open: boolean }[];
};

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест проверки связи с отключением');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
  await k.ok('admin', 'PATCH', '/settings', { emergencyThreshold: 100 });
  water = await k.outage('lead', [k.place('h1')]);
  porch = await k.outage('lead', [k.place('h2', { entrances: ['2'] })]);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('подтвердить нельзя', () => {
  it('опасность: заявка и сигнал остаются, причина не помогает, остальные в списке связаны; снял человек — можно с причиной', async () => {
    const gas = (await k.phone('h1', 'нет воды, пахнет газом')).id;
    const plain = (await k.phone('h1', 'нет воды')).id;
    expect(await signals(gas)).toMatchObject([{ open: true }]);
    const r = await link([gas, plain]);
    expect(r).toMatchObject([{ linked: false, code: 'hazard_open' }, { linked: true }]);
    expect(await link([gas], 'Проверил')).toMatchObject([{ linked: false, code: 'hazard_open' }]);
    const [s] = await signals(gas);
    expect(s!.open).toBe(true);
    expect(await k.task(gas)).toMatchObject({ status: 'new', hazard: 'gas', resolution: null });
    expect(await k.task(plain)).toMatchObject({ status: 'closed', resolution: 'outage' });
    const { dangersVersion } = ((await k.ok('disp', 'GET', '/signals?scope=all')).items as { id: string; dangersVersion: string }[]).find((x) => x.id === s!.id)!;
    await k.ok('disp', 'POST', `/signals/${s!.id}/dismiss`, { dangersVersion, basis: 'Проверили на месте' });
    // Слова о газе остались, поэтому списком не закрывается и после «Не авария».
    expect(await link([gas])).toMatchObject([{ linked: false, code: 'reason_needed' }]);
    expect(await link([gas], 'Выезжали, газа нет')).toMatchObject([{ linked: true }]);
  });

  it.each([
    ['нет отопления', 'other_resource'], ['нет воды, течёт кран', 'own_fault'], ['нет воды только у нас', 'own_fault'],
    ['нет холодной и горячей воды', 'other_resource'], ['нет воды и света', 'other_resource'],
  ])('%s — остаётся самостоятельной заявкой, причиной не обходится', async (said, code) => {
    const { id } = await k.phone('h1', said);
    expect((await k.task(id)).outage).toBeNull();
    for (const note of [undefined, 'Уверен, что из-за отключения']) {
      const [r] = await link([id], note);
      expect(r).toMatchObject({ linked: false, code });
      expect(r!.message).toBeTruthy();
    }
    expect(await k.task(id)).toMatchObject({ status: 'new', resolution: null });
  });
});

describe.skipIf(!url)('неоднозначно — решает диспетчер с причиной', () => {
  it('в списке пропускается; отдельно с причиной связывается, причина — в истории отключения, а не в журнале', async () => {
    const weak = (await k.phone('h1', 'слабый напор холодной воды')).id;
    const plain = (await k.phone('h1', 'нет воды')).id;
    expect(await link([weak, plain])).toMatchObject([{ linked: false, code: 'reason_needed' }, { linked: true }]);
    expect((await k.call('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [weak, plain], note: 'Обоим' })).status).toBe(400);
    expect(await link([weak], '   ')).toMatchObject([{ code: 'reason_needed' }]);
    expect(await link([weak], 'Созвонился: воды нет совсем')).toMatchObject([{ linked: true }]);
    const { number } = await k.task(weak);
    const history = (await k.ok('lead', 'GET', `/outages/${water.id}/history`)).items as { note: string | null }[];
    expect(history.map((h) => h.note)).toContain(`№${number}: Созвонился: воды нет совсем`);
    const { rows } = await k.sql(`select details::text as d from audit.journal where org_id = $1`, [k.orgId]);
    expect(rows.filter((r) => r.d.includes('Созвонился'))).toEqual([]);
    // Повтор уже связанного — успех, второй записи в истории нет.
    expect(await link([weak])).toMatchObject([{ linked: true }]);
    expect((await k.ok('lead', 'GET', `/outages/${water.id}/history`)).items).toHaveLength(history.length);
  });

  it('отключён один подъезд: известен и совпал — можно, неизвестен — с причиной, другой — нельзя', async () => {
    const call = async (entrance?: string) => (await k.phone('h2', 'нет воды', { address: { text: text.h2, houseExternalId: 'h2', premise: '7', entrance } })).id;
    const [same, unknown, other] = [await call('2'), await call(), await call('5')];
    expect((await k.task(unknown)).outage).toMatchObject({ link: 'check' });
    expect((await k.task(other)).outage).toBeNull();
    const r = await link([same, unknown, other], undefined, porch);
    expect(r.map((x) => x.code ?? 'ok')).toEqual(['ok', 'reason_needed', 'not_covered']);
    expect(await link([other], 'Всё равно', porch)).toMatchObject([{ code: 'not_covered' }]);
    expect(await link([unknown], 'Квартира во втором подъезде', porch)).toMatchObject([{ linked: true }]);
  });
});

describe.skipIf(!url)('исправили заявку, которая ждёт проверки', () => {
  const actions = async (id: string) => ((await k.ok('disp', 'GET', `/tasks/${id}/history`)).items as { action: string }[]).map((h) => h.action);

  it('дом вне отключения: связь снята, служба нового дома, срок прежний, закрыть отключением нельзя', async () => {
    const { id } = await k.phone('h1', 'нет воды');
    const before = await k.task(id);
    const after = await edit(id, address('h4'));
    expect(after).toMatchObject({ status: 'new', outage: null, serviceId: k.ids.b, attentionReason: null, needsAttention: false, dueAt: before.dueAt });
    expect(await actions(id)).toEqual(expect.arrayContaining(['outage_off', 'edit']));
    expect(await link([id])).toMatchObject([{ linked: false, code: 'not_covered' }]);
  });

  it('дом под другим отключением — связь с ним, снова на проверку', async () => {
    const second = await k.outage('lead', [k.place('h4')]);
    const { id } = await k.phone('h1', 'нет воды');
    const after = await edit(id, address('h4'));
    expect(after).toMatchObject({ outage: { id: second.id, link: 'check' }, attentionReason: 'outage_check', serviceId: k.ids.b, assigneeId: null });
    expect(await link([id])).toMatchObject([{ code: 'not_covered' }]);
    expect(await link([id], undefined, second)).toMatchObject([{ linked: true }]);
  });

  it('подъезд: свой — связь остаётся, чужой — снята', async () => {
    const { id } = await k.phone('h2', 'нет воды');
    expect((await edit(id, address('h2', { entrance: '2' }))).outage).toMatchObject({ id: porch.id, link: 'check' });
    expect(await edit(id, address('h2', { entrance: '4' }))).toMatchObject({ outage: null, attentionReason: null });
  });

  it.each(['нет воды, пахнет газом', 'нет воды, течёт кран', 'нет отопления'])('описание стало «%s» — самостоятельная заявка', async (description) => {
    const { id } = await k.phone('h1', 'нет воды');
    expect(await edit(id, { description })).toMatchObject({ status: 'new', outage: null });
    expect((await link([id]))[0]!.linked).toBe(false);
  });

  it('квартира и уточнение той же жалобы связь не меняют', async () => {
    const { id } = await k.phone('h1', 'нет воды');
    expect(await edit(id, { ...address('h1', { premise: '9' }), description: 'нет холодной воды с утра' }))
      .toMatchObject({ outage: { id: water.id, link: 'check' }, attentionReason: 'outage_check' });
    expect(await actions(id)).not.toContain('outage_off');
  });

  it('адрес правят, пока другой подтверждает связь: никто не зависает, чужой дом отключением не закрыт', async () => {
    for (let i = 0; i < 8; i++) {
      const { id } = await k.phone('h1', 'нет воды');
      const [e, l] = await Promise.all([k.call('disp', 'PATCH', `/tasks/${id}`, address('h3')), k.call('lead', 'POST', `/outages/${water.id}/tasks`, { taskIds: [id] })]);
      const t = await k.task(id);
      expect(l.status).toBe(200);
      expect([200, 409]).toContain(e.status);
      expect(t.address.houseId === k.ids.h3).toBe(t.status !== 'closed');
    }
  });
});

describe.skipIf(!url)('у заявки, которая ждёт проверки, сменили вид работ', () => {
  it.each([
    ['Нет холодной воды', { outage: { link: 'check' }, attentionReason: 'outage_check', hazard: null }, 'связана'],
    ['Нет отопления', { outage: { link: 'check' }, attentionReason: 'outage_check', hazard: null }, 'reason_needed'],
    ['Течь трубы', { outage: null, attentionReason: null, hazard: null }, 'own_fault'],
    ['Запах газа', { outage: null, attentionReason: null, hazard: 'gas' }, 'hazard_open'],
  ])('%s', async (title, expected, result) => {
    const { id } = await k.phone('h1', 'нет воды');
    const workTypeId = (await k.ok('admin', 'POST', '/work-types', { code: `wt_${title.length}_${result.length}`, title, dueMinutes: 60 })).id;
    // Другой службе ждущую не передать и с новым видом работ.
    const refused = await k.call('disp', 'POST', `/tasks/${id}/transfer`, { serviceId: k.ids.power, workTypeId, reason: 'Проверка' });
    expect(refused).toMatchObject({ status: 409, body: { code: 'outage_check' } });
    expect(await k.ok('disp', 'POST', `/tasks/${id}/classify`, { workTypeId })).toMatchObject({ status: 'new', assigneeId: null, workTypeId, ...expected });
    expect((await link([id]))[0]!.code ?? 'связана').toBe(result);
  });
});
