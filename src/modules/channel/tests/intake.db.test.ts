// Правила приёма, принятые владельцем 25.12.2026: 3 — «Передать диспетчеру», 4 — одно напоминание, 5 — причина жителю, 6 — срок со времени обращения.
// Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { queueKit, type QueueKit } from '../../../testing/queue-kit.ts';
import type { Resident } from '../../../testing/resident.ts';
import { DEFAULT_HOURS } from '../../settings/service/bot-hours.ts';
import { recoverIncoming } from '../service/incoming.ts';
import { runUnfinished } from '../service/unfinished.ts';

let q: QueueKit;
beforeAll(async () => {
  if (url) q = await queueKit('Тест правил приёма');
});
afterAll(async () => q?.k.close());

const close = (id: string, body: object) => q.k.call('duty', 'POST', `/resident-messages/unparsed/${id}/close`, body);
const items = async () => (await q.unparsed()).body.items as { id: string; text: string; reason: string; sentAt: string }[];
async function passed(p: Resident): Promise<string> {
  await p.text('ыыы ооо');
  expect(await p.text('ффф ццц')).toContain('Передать диспетчеру');
  expect(await p.press('pass')).toContain('Передал диспетчеру');
  return (await items()).at(-1)!.id;
}
const later = (p: Resident, ago: string) => q.k.sql(`update channel.dialogs set updated_at = now() - $3::interval where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId, ago]);
/** По часам организации сейчас день: проверка не зависит от времени запуска. */
const noon = async () => {
  const zone = new Date().getUTCHours() - 12;
  await q.k.sql(`update core.org_settings set bot_hours = $2 where org_id = $1`, [q.k.orgId, JSON.stringify({ ...DEFAULT_HOURS, timezone: `Etc/GMT${zone >= 0 ? '+' : ''}${zone}` })]);
};

describe.skipIf(!url)('передать диспетчеру', () => {
  it('[7-10] рассказ виден в «Прочитайте сами», есть сигнал, после перезапуска боту не возвращается, заявки нет', async () => {
    const p = q.someone();
    const id = await passed(p);
    expect((await items()).at(-1)).toMatchObject({ id, reason: 'asked', text: 'ыыы ооо\nффф ццц', waitsAnswer: true, residentName: 'Тест Житель' });
    expect(await q.k.run()).toContain('duty:unparsed');
    await recoverIncoming(q.k.t.appPool);
    await q.job();
    expect((await items()).map((m) => m.id)).toContain(id);
    expect(await p.tasks()).toEqual([]);
    await close(id, { reason: 'no_work' });
  });
});

describe.skipIf(!url)('закрыли без заявки', () => {
  it('[7-11] без причины не закрыть; причина и что дальше приходят жителю один раз', async () => {
    const p = q.someone();
    const id = await passed(p);
    expect(await close(id, {})).toMatchObject({ status: 409, body: { code: 'reason_needed' } });
    expect(await close(id, { reason: 'answered', text: '  ' })).toMatchObject({ status: 409, body: { code: 'text_needed' } });
    expect((await close(id, { reason: 'answered', text: 'Воду включат в 18:00' })).status).toBe(204);
    const got = await p.read();
    expect(got).toContain('Воду включат в 18:00');
    expect(got).toContain('напишите сюда');
    expect(await close(id, { reason: 'no_work' })).toMatchObject({ status: 409, body: { code: 'already_closed' } });
    expect(await p.read()).toBe('');
  });

  it('[7-12] «уточните»: ответ жителя приходит диспетчеру вместе с прежними словами', async () => {
    const p = q.someone();
    const id = await passed(p);
    expect((await close(id, { reason: 'clarify', text: 'Что именно не работает?' })).status).toBe(204);
    expect(await p.read()).toContain('Что именно не работает?');
    expect(await p.text('домофон в третьем подъезде')).toContain('Передал диспетчеру');
    const again = (await items()).at(-1)!;
    expect(again.text).toBe('ыыы ооо\nффф ццц\nУточнил: домофон в третьем подъезде');
    await close(again.id, { reason: 'by_phone' });
  });

  it('[7-13] слов жителя в журнале нет', async () => {
    const { rows } = await q.k.sql(`select details::text as d from audit.journal where org_id = $1 and details::text like '%"answer"%'`, [q.k.orgId]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.d).join()).not.toMatch(/ыыы|18:00/);
  });
});

describe.skipIf(!url)('брошенная заявка', () => {
  it('[7-14] одно напоминание через полчаса, не раньше; «Продолжить» возвращает на тот же шаг', async () => {
    await noon();
    const p = q.someone();
    await p.text('Капает кран на кухне');
    await runUnfinished(q.k.t.appPool);
    expect(await p.read()).toBe('');
    await later(p, '31 minutes');
    await runUnfinished(q.k.t.appPool);
    await runUnfinished(q.k.t.appPool);
    const got = await p.read();
    expect(got.match(/не отправили/g)).toHaveLength(1);
    expect(got).toContain('Капает кран на кухне');
    await later(p, '2 hours');
    await runUnfinished(q.k.t.appPool);
    expect(await p.read()).toBe('');
    expect(await p.press('resume')).toMatch(/адрес/i);
  });

  it('[7-15] старое, пустое и уже переданное не напоминается', async () => {
    const [old, idle, danger] = [q.someone(), q.someone(), q.someone()];
    await old.text('Капает кран на кухне');
    await idle.text('меню');
    await danger.text('Пахнет газом');
    await later(old, '4 days');
    await later(idle, '1 hour');
    await later(danger, '1 hour');
    await runUnfinished(q.k.t.appPool);
    for (const p of [old, idle, danger]) expect(await p.read()).not.toContain('не отправили');
  });
});

describe.skipIf(!url)('срок со времени обращения', () => {
  const create = (extra: object) => q.k.call('duty', 'POST', '/tasks', { workTypeId: q.k.ids.wt, title: 'Со слов жителя', address: { text: 'ул. Выдуманная, 15' }, ...extra });
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  it('[7-16] заявка по вчерашним словам: срок от них; опасность — новость этой минуты; будущее и старьё не приняты', async () => {
    const [now, was] = [(await create({})).body, (await create({ receivedAt: ago(20) })).body];
    expect(was.receivedAt.slice(0, 16)).toBe(ago(20).slice(0, 16));
    expect(Date.parse(now.dueAt) - Date.parse(was.dueAt)).toBeGreaterThan(19 * 3_600_000);
    const gas = await create({ receivedAt: ago(30), description: 'Пахнет газом в подъезде' });
    expect(Date.now() - Date.parse(gas.body.receivedAt)).toBeLessThan(60_000);
    expect(await q.k.run()).toContain('duty:emergency');
    expect((await create({ receivedAt: ago(-1) })).status).toBe(400);
    expect((await create({ receivedAt: ago(24 * 32) })).status).toBe(400);
  });
});
