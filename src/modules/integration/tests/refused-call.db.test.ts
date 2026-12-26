// Запись звонка программа не приняла, а агент её не повторит: о ней узнаёт диспетчер. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { at, Kit } from '../../../testing/outages.ts';
import { runSignalsFor } from '../../signals/index.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест непринятой записи звонка');
  await k.person('lead', ['dispatcher']);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());

const row = async (id: string) => (await k.sql(
  `select number, status, hazard, description, original_text as original, needs_attention as need, attention_reason as reason, version from core.tasks where id = $1`, [id])).rows[0];
const notes = async (id: string) => (await k.sql(`select text, author_id as author from core.task_notes where task_id = $1 order by created_at, id`, [id])).rows;
const continued = async (id: string) => (await k.sql(
  `select details->>'continuedAs' as id from audit.journal where object_id = $1 and details ? 'continuedAs' order by created_at`, [id])).rows.map((r) => r.id as string);
const sweep = () => runSignalsFor(k.t.appPool, k.orgId, { send: async () => ({ ok: true }) }, { warn: () => undefined });
const alarms = async (id: string) => (await k.sql(
  `select s.id from core.signals s join core.tasks t on s.subject_id = coalesce(t.emergency_group, t.id) where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [id])).rows.length;
const item = (externalId: string, extra: object) => ({
  externalId, receivedAt: at(-1), topicCode: 'ВОДА', topicText: 'Вода', text: 'Нет воды', applicantPhone: '+70000000000',
  address: { text: 'ул. Выдуманная, 15', houseExternalId: 'h1', premise: '7' }, state: 'transferred', ...extra,
});
const push = async (...items: object[]) => (await k.agent('/integration/calls', items)).body;
const byCall = async (id: string) => (await k.sql(`select id from core.tasks where org_id = $1 and source_external_id = $2`, [k.orgId, `accounting:${id}`])).rows.map((r) => r.id as string);
/** Форма записи не та. */
const BAD = { state: 'нет такого' };

describe.skipIf(!url)('запись звонка не принята: об этом узнаёт диспетчер', () => {
  it('новый звонок: короткая заявка диспетчеру с номером и словами, приняли потом — та же заявка с текстом записи', async () => {
    const body = await push(item('r1', { ...BAD, text: 'Искрит щиток в подъезде' }), item('r1b', {}));
    expect(body).toMatchObject({ created: 1, rejected: [{ externalId: 'r1' }] });
    const [id, ...more] = await byCall('r1');
    expect(more).toEqual([]);
    const r = await row(id!);
    expect(r).toMatchObject({ need: true, reason: 'unknown_topic', status: 'new' });
    expect(r.hazard).not.toBeNull();
    expect(r.description).toContain('№ r1.');
    expect(r.description).toContain('Искрит щиток в подъезде');
    await sweep();
    expect(await alarms(id!)).toBe(1);
    await push(item('r1', { text: 'Искрит щиток в подъезде, третий этаж' }));
    expect(await byCall('r1')).toEqual([id]);
    expect((await row(id!)).description).toBe('Искрит щиток в подъезде, третий этаж');
  });

  it('правка известного звонка: пометка и непринятые слова один раз, об опасности зовут; приняли — пометка снята', async () => {
    const { id } = await k.phone('h2', 'капает кран', { externalId: 'r2' });
    await k.sql(`update core.tasks set needs_attention = false, attention_reason = null where id = $1`, [id]);
    for (let i = 0; i < 2; i += 1) expect(await push(item('r2', { ...BAD, text: 'капает кран, пахнет газом' }))).toMatchObject({ rejected: [{ externalId: 'r2' }] });
    expect(await row(id)).toMatchObject({ need: true, reason: 'call_mismatch', hazard: 'gas', description: 'капает кран' });
    expect(await notes(id)).toHaveLength(1);
    expect((await notes(id))[0].text).toContain('капает кран, пахнет газом');
    await k.phone('h2', 'капает кран, пахнет газом', { externalId: 'r2' });
    expect(await row(id)).toMatchObject({ need: false, reason: null, description: 'капает кран, пахнет газом' });
  });
});

describe.skipIf(!url)('запись звонка не принята: пометка снимается, закрытое и история', () => {
  it('пометку снимает и правка диспетчера', async () => {
    const { id } = await k.phone('h2', 'капает кран', { externalId: 'r3' });
    await k.sql(`update core.tasks set needs_attention = false, attention_reason = null where id = $1`, [id]);
    await push(item('r3', { ...BAD, text: 'капает кран и смеситель' }));
    expect((await row(id)).reason).toBe('call_mismatch');
    await k.ok('disp', 'PATCH', `/tasks/${id}`, { description: 'Капает кран и смеситель' });
    expect(await row(id)).toMatchObject({ need: false, reason: null });
  });

  it('заявка закрыта: непринятая правка с опасностью заводит одну новую, без опасности — ничего', async () => {
    const { id } = await k.phone('h4', 'капает кран', { externalId: 'r4' });
    await k.ok('disp', 'POST', `/tasks/${id}/cancel`, { reason: 'Повтор другой заявки' });
    await push(item('r4', { ...BAD, text: 'капает кран на кухне' }));
    expect(await continued(id)).toEqual([]);
    for (let i = 0; i < 2; i += 1) await push(item('r4', { ...BAD, text: 'капает кран, пахнет газом' }));
    const next = await continued(id);
    expect(next).toHaveLength(1);
    expect((await row(next[0]!)).hazard).toBe('gas');
  });

  it('запись из истории, без номера и прочитанная раньше принятой — заявок и пометок нет', async () => {
    const count = async () => (await k.sql(`select count(*)::int as n from core.tasks where org_id = $1`, [k.orgId])).rows[0].n;
    const was = await count();
    const body = await push(item('r5', { ...BAD, receivedAt: at(-60 * 24 * 30) }), { ...BAD, text: 'Пахнет газом' });
    expect(body.rejected).toHaveLength(2);
    expect(await count()).toBe(was);
  });
});
