// Отключение и аварийные сигналы вместе: живую аварию отключением не закрыть, правка записи СТЭК возвращает закрытое. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/outages.ts';
import { runSignalsFor } from '../../signals/index.ts';

let k: Kit;
let water: { id: string };
let n = 0;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест отключение и авария');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
  await k.ok('admin', 'PATCH', '/settings', { emergencyThreshold: 3 });
  water = await k.outage('lead', [k.place('h1')]);
});
afterAll(async () => k?.close());

const link = async (outageId: string, ids: string[]) => (await k.ok('disp', 'POST', `/outages/${outageId}/tasks`, { taskIds: ids })).items;
/** Одно обращение с причиной. */
const linkBecause = async (id: string, note: string) =>
  (await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [id], note, expectedVersion: (await k.task(id)).version })).items[0];
const signals = async () => {
  await runSignalsFor(k.t.appPool, k.orgId, { send: async () => ({ ok: true }) } as never, { warn: () => undefined } as never);
  return (await k.ok('disp', 'GET', '/signals?scope=all')).items as { id: string; kind: string; dangersVersion: string | null }[];
};
const actions = async (id: string) => ((await k.ok('disp', 'GET', `/tasks/${id}/history`)).items as { action: string }[]).map((h) => h.action);
/** Звонок и его правка — одна запись. */
const recorded = (text: string) => {
  const externalId = `r${++n}`;
  return k.phone('h1', text, { externalId }).then(({ id }) => ({ id, edit: (next: string, extra: object = {}) => k.phone('h1', next, { externalId, ...extra }) }));
};
const closed = async (text = 'нет холодной воды') => {
  const r = await recorded(text);
  expect(await link(water.id, [r.id])).toMatchObject([{ linked: true }]);
  return r;
};

describe.skipIf(!url)('по дому идёт авария «много обращений»', () => {
  it('отключением не закрыть ни одну; сказали «Не авария» — закрываются все', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push((await k.phone('h4', 'нет холодной воды')).id);
    const s = (await signals()).find((x) => x.kind === 'emergency')!;
    const o = await k.outage('lead', [k.place('h4')]);
    const refused = (await link(o.id, ids)) as { linked: boolean; code: string; message: string }[];
    expect(refused.map((r) => [r.linked, r.code])).toEqual(ids.map(() => [false, 'emergency_active']));
    expect(refused[0]!.message).toContain('Не авария');
    expect((await k.task(ids[0]!)).status).toBe('new');
    await k.ok('disp', 'POST', `/signals/${s.id}/dismiss`, { dangersVersion: s.dangersVersion, basis: 'Проверили на месте' });
    expect((await link(o.id, ids)).every((r: { linked: boolean }) => r.linked)).toBe(true);
  });
});

describe.skipIf(!url)('причина связи с отключением', () => {
  it('в ней названа опасность — не закрывается, людей зовём, в истории отключения её нет; сказано, что опасности нет, — закрывается', async () => {
    const { id } = await recorded('слабый напор холодной воды');
    const said = await linkBecause(id, 'Житель говорит, что пахнет газом');
    expect(said).toMatchObject({ linked: false, code: 'emergency_active' });
    expect(said.message).toContain('сигнал об аварии отправлен');
    expect(await k.task(id)).toMatchObject({ status: 'new', resolution: null, emergency: true });
    const { items } = await k.ok('lead', 'GET', `/outages/${water.id}/history`);
    expect(JSON.stringify(items)).not.toContain('пахнет');
    expect(await linkBecause((await recorded('слабый напор холодной воды')).id, 'Созвонился: воды нет совсем, газом не пахнет')).toMatchObject({ linked: true });
  });
});

describe.skipIf(!url)('оператор исправил запись, а обращение закрыто отключением', () => {
  it.each(['нет холодной воды, течёт кран', 'нет холодной воды и света'])('стало «%s» — то же обращение в работе, один раз', async (text) => {
    const r = await closed();
    await r.edit(text);
    const t = await k.task(r.id);
    expect(t).toMatchObject({ status: 'new', outage: null, resolution: null, description: text });
    await r.edit(text);
    expect((await k.task(r.id)).version).toBe(t.version);
    expect((await actions(r.id)).filter((a) => a === 'outage_repair')).toHaveLength(1);
  });

  it('дописали газ — то же обращение с сигналом, второй заявки нет', async () => {
    const r = await closed();
    await r.edit('нет холодной воды, пахнет газом');
    expect(await k.task(r.id)).toMatchObject({ status: 'new', outage: null, hazard: 'gas' });
    await signals();
    // По дому в проверке уже много обращений: заявка может войти в их аварию.
    const { rows } = await k.sql(`select s.id from core.signals s join core.tasks t on s.subject_id = coalesce(t.emergency_group, t.id)
      where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [r.id]);
    expect(rows).toHaveLength(1);
    expect((await k.sql(`select 1 from core.tasks where org_id = $1 and description like 'Дополнение к заявке%'`, [k.orgId])).rowCount).toBe(0);
  });

  it('непонятное ждёт диспетчера с той же связью; то же самое другими словами остаётся закрытым', async () => {
    const r = await closed();
    await r.edit('нет холодной воды, вода в доме');
    expect(await k.task(r.id)).toMatchObject({ status: 'new', outage: { id: water.id, link: 'check' }, attentionReason: 'outage_check' });
    expect(await link(water.id, [r.id])).toMatchObject([{ linked: false, code: 'reason_needed' }]);
    const same = await closed();
    await same.edit('нет ХВС во всём доме');
    expect(await k.task(same.id)).toMatchObject({ status: 'closed', resolution: 'outage' });
  });

  it('работу внешняя система уже закончила — не возвращается', async () => {
    const r = await closed();
    await r.edit('нет холодной воды, течёт кран', { state: 'finished' });
    expect(await k.task(r.id)).toMatchObject({ status: 'closed', resolution: 'outage' });
  });
});

describe.skipIf(!url)('оператор исправил запись, а обращение ждёт проверки связи', () => {
  it.each([
    ['нет холодной воды, течёт кран', null, 'own_fault', null], ['нет холодной воды, пахнет газом', null, 'hazard_open', 'gas'],
    ['нет холодной воды, вода в доме', { link: 'check' }, 'reason_needed', null], ['нет ХВС во всём доме', { link: 'check' }, 'закрыта', null],
  ])('стало «%s»', async (text, outage, result, hazard) => {
    const r = await recorded('нет холодной воды');
    expect((await k.task(r.id)).outage).toMatchObject({ link: 'check' });
    await r.edit(text);
    const t = await k.task(r.id);
    expect(t).toMatchObject({ status: 'new', hazard, description: text });
    if (outage) expect(t.outage).toMatchObject(outage);
    else expect(t.outage).toBeNull();
    expect((await link(water.id, [r.id]))[0].code ?? 'закрыта').toBe(result);
  });
});
