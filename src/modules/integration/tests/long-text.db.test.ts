// Длинная запись звонка: вместе с припиской программы она не помещалась в описание (2000 знаков), и база отвергала её целиком —
// вместе с дописанной опасностью. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/outages.ts';
import { runSignalsFor } from '../../signals/index.ts';
import { addLine, clarifyByResident, dangerInChat } from '../../tasks/index.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест длинной записи звонка');
  await k.person('lead', ['dispatcher']);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());

/** Спокойный текст ровно такой длины; end — последние слова. */
const long = (n: number, end = '') => 'Капает кран на кухне. '.repeat(100).slice(0, n - end.length) + end;
const GAS = ' Пахнет газом!';
const row = async (id: string) => (await k.sql(
  `select number, status, hazard, description, original_text as original, needs_attention as need, attention_reason as reason, version from core.tasks where id = $1`, [id])).rows[0];
const notes = async (id: string) => (await k.sql(`select text, author_id as author from core.task_notes where task_id = $1 order by created_at, id`, [id])).rows;
/** Полный текст, разложенный по записям хода заявки: части подписаны и вместе дают исходный знак в знак. */
const whole = async (id: string, label: string) => (await notes(id)).filter((n) => n.author === null && n.text.startsWith(label))
  .map((n) => n.text as string).sort((a, b) => a.localeCompare(b, 'ru')).map((t) => t.replace(/^[^:]*: /u, '')).join('');
const continued = async (id: string) => (await k.sql(
  `select details->>'continuedAs' as id from audit.journal where object_id = $1 and details ? 'continuedAs' order by created_at`, [id])).rows.map((r) => r.id as string);
const sweep = () => runSignalsFor(k.t.appPool, k.orgId, { send: async () => ({ ok: true }) }, { warn: () => undefined });
const alarms = async (id: string) => (await k.sql(
  `select s.id from core.signals s join core.tasks t on s.subject_id = coalesce(t.emergency_group, t.id) where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [id])).rows.length;

describe.skipIf(!url)('исправили длинную запись звонка', () => {
  it('описание правил диспетчер: его слова целы, запись сохранена полностью, об опасности зовут', async () => {
    const e = { externalId: 'l1' };
    const { id } = await k.phone('h1', long(1990), e);
    const mine = `${long(1900)} Звонить после шести.`;
    await k.ok('disp', 'PATCH', `/tasks/${id}`, { description: mine });
    const text = long(1986, GAS);
    expect((await k.phone('h1', text, e)).reply).toMatchObject({ updated: 1 });
    await sweep();
    const r = await row(id);
    expect(r.description.startsWith(mine)).toBe(true);
    expect(r.hazard).toBe('gas');
    expect(r.description).toContain('полный текст в ходе заявки');
    expect(await whole(id, 'Исправлено в записи звонка')).toBe(text);
    expect(await alarms(id)).toBe(1);
    // Прочитали ещё раз — ничего нового.
    const before = [await row(id), await notes(id)];
    expect((await k.phone('h1', text, e)).reply).toMatchObject({ unchanged: 1 });
    expect([await row(id), await notes(id)]).toEqual(before);
  });

  it('заявка закрыта: опасность в конце длинной записи заводит новую с полным текстом', async () => {
    const e = { externalId: 'l2' };
    const { id } = await k.phone('h2', long(1990), e);
    await k.ok('disp', 'POST', `/tasks/${id}/cancel`, { reason: 'Повтор другой заявки' });
    const text = long(2000, GAS);
    expect((await k.phone('h2', text, e)).reply).toMatchObject({ updated: 1 });
    const [next, ...more] = await continued(id);
    expect(more).toEqual([]);
    await sweep();
    expect((await row(next!)).hazard).toBe('gas');
    const r = await row(next!);
    expect(r.original.endsWith(text)).toBe(true);
    expect(r.description).toContain('Полный текст в ходе заявки');
    expect(await whole(next!, 'Полный текст')).toBe(r.original);
    expect(await alarms(next!)).toBe(1);
    expect((await k.phone('h2', text, e)).reply).toMatchObject({ unchanged: 1 });
    // Запись исправили ещё раз: это слова той же новой заявки, и они тоже целы.
    const again = long(2000, ' Пахнет газом! Код 25.');
    await k.phone('h2', again, e);
    expect(await continued(id)).toHaveLength(1);
    expect((await whole(next!, 'Исправлено в записи звонка')).endsWith(again)).toBe(true);
    expect((await row(next!)).description).not.toContain('Исправлено в записи звонка');
  });
});

describe.skipIf(!url)('исправили длинную запись: что остаётся в заявке', () => {
  it('слова об опасности уже были в длинной правке: мелкое исправление той же записи второй тревоги не поднимает', async () => {
    const e = { externalId: 'l3' };
    const { id } = await k.phone('h3', long(1990), e);
    await k.ok('disp', 'PATCH', `/tasks/${id}`, { description: long(1990, ' Код 7.') });
    await k.phone('h3', long(1986, GAS), e);
    const named = async () => (await k.sql(`select count(*)::int as n from audit.journal where object_id = $1 and details ? 'dangerIds'`, [id])).rows[0].n;
    const was = await named();
    await k.phone('h3', long(1980, GAS), e);
    expect(await named()).toBe(was);
    // В описании места не было даже для пометки: слова диспетчера целы, обе правки — в ходе заявки.
    expect((await row(id)).description).toBe(long(1990, ' Код 7.'));
    expect(await notes(id)).toHaveLength(4);
  });

  it('короткая правка работает как раньше: заменяет текст, к словам диспетчера добавляется, записей в ходе заявки нет', async () => {
    const e = { externalId: 'l4' };
    const { id } = await k.phone('h4', 'капает кран', e);
    await k.phone('h4', 'капает кран в ванной', e);
    expect((await row(id)).description).toBe('капает кран в ванной');
    await k.ok('disp', 'PATCH', `/tasks/${id}`, { description: 'Кран в ванной' });
    await k.phone('h4', 'капает кран и смеситель', e);
    expect((await row(id)).description).toBe('Кран в ванной\nИсправлено в записи звонка: капает кран и смеситель');
    expect(await notes(id)).toEqual([]);
  });

  it('исправили адрес, а в описании места нет: прежние слова целы, адрес записи — в ходе заявки', async () => {
    const e = { externalId: 'l5' };
    const at = (h: string, n: number) => ({ address: { text: `ул. Выдуманная, ${n}`, houseExternalId: h, premise: '9' } });
    const { id } = await k.phone('h1', long(1990), { ...e, ...at('h1', 15) });
    await k.ok('disp', 'PATCH', `/tasks/${id}`, { address: { houseId: k.ids.h2, text: 'ул. Выдуманная, 16', premise: '3' } });
    for (let i = 0; i < 2; i += 1) await k.phone('h3', long(1990), { ...e, ...at('h3', 17) });
    expect((await row(id)).description).toBe(long(1990));
    expect((await notes(id)).map((n) => n.text)).toEqual(['В записи звонка исправлен адрес: ул. Выдуманная, 17, кв. 9']);
  });
});

describe.skipIf(!url)('остальные приписки программы к полному описанию', () => {
  const full = async (h: 'h1' | 'h4') => (await k.phone(h, long(2000))).id;

  it('житель замолчал, соседи пишут об опасности, житель уточнил квартиру: ничего не отвергнуто и не повторено', async () => {
    const id = await full('h1');
    const db = <T,>(fn: (c: PoolClient) => Promise<T>) => withOrg(k.t.appPool, k.orgId, fn);
    for (let i = 0; i < 2; i += 1) {
      await db((c) => addLine(c, k.orgId, id, 'Житель не завершил обращение.'));
      await db((c) => dangerInChat(c, { orgId: k.orgId, actorId: null }, id, { said: 'Пахнет газом', reported: false, about: 'запах газа' }));
    }
    const saved = await db((c) => clarifyByResident(c, { orgId: k.orgId, userId: null }, id, { premise: '21', describe: (now) => `${now}\nМесто: подвал.` }));
    expect(saved).toBe('saved');
    expect(await row(id)).toMatchObject({ description: long(2000), hazard: 'gas' });
    expect((await notes(id)).map((n) => n.text).sort()).toEqual([
      'В домовом чате пишут об опасности: запах газа.', 'Отметка программы: Житель не завершил обращение.', 'Уточнил житель: Место: подвал.',
    ]);
  });
});
