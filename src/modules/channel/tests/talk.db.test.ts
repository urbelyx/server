// Разговор после подачи заявки на настоящей базе: фото → заявка, вопрос сотрудника → ответ жителя, оценка, чужие заявки.
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runPhotoCleanup } from '../service/photos.ts';

process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'resident-photos-'));
let t: TestDb;
let bot: string;
let orgId: string;
let png: Buffer;
let n = 0;
let task = '';
let leakId = '';
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const ev = (who: string, extra: object, eventId = `t${++n}`) => ({
  eventId, channel: 'max', kind: 'message', chat: { id: `chat-${who}`, kind: 'dialog' }, sender: { id: who, name: 'Тест Житель' },
  sentAt: new Date().toISOString(), ...extra,
});
async function send(who: string, extra: object, eventId?: string) {
  const r = await t.api.raw('POST', '/channel/events', ev(who, extra, eventId), bot);
  expect(r.status).toBe(202);
}
const press = (who: string, button: string) => send(who, { kind: 'button', button });
async function upload(eventId: string, index = 0, body = png, type = 'image/png', token = bot) {
  const res = await t.api.app.inject({
    method: 'POST', url: `/channel/photos?channel=max&eventId=${eventId}&index=${index}`, payload: body,
    headers: { authorization: `Bearer ${token}`, 'content-type': type },
  });
  return { status: res.statusCode, body: res.json() };
}
/** Разобрать накопленное, не дожидаясь паузы, и забрать ответы бота. */
async function replies(): Promise<{ text: string; buttons: { action: string | null }[][] }[]> {
  await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [orgId]);
  const out = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  for (const m of out.body.items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return out.body.items.length > 0 ? [...out.body.items, ...(await replies())] : [];
}
const said = async () => (await replies()).map((r) => r.text).join('\n');
const talkOf = async (who = 'disp') => (await call(who, 'GET', `/tasks/${task}/resident-messages`)).body;
async function person(name: string, roles: string[], memberships: object[] = []) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#a33' } }).png().toBuffer();
  orgId = await seedOrg(t, 'Тест разговора');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual', isDefault: true });
  const other = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 2', deliveryMode: 'manual' })).body.id;
  await person('disp', ['dispatcher']);
  await person('stranger', ['worker'], [{ serviceId: other, position: 'worker' }]);
  const leak = (await call('admin', 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 120 })).body.id;
  leakId = leak;
  await call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'pipe_leak', workTypeId: leak }] });
  const house = { externalId: 'h1', address: { text: 'ул. Выдуманная, 15', street: 'Выдуманная', number: '15' }, active: true };
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: [house] }, agent);
  await call('admin', 'PATCH', '/settings', { residentReplies: true });
});
afterAll(async () => t?.close());

describe.skipIf(!url)('фото жителя', () => {
  it('приём: только бот, только картинка, повтор — тот же номер', async () => {
    const first = await upload('ph-1');
    expect(first.status).toBe(201);
    expect((await upload('ph-1')).body).toEqual(first.body);
    expect((await upload('ph-2', 0, Buffer.from('не картинка'))).status).toBe(415);
    await call('disp', 'GET', '/me');
    const staff = (t.api as unknown as { tokens: Map<string, string> }).tokens.get('disp')!;
    expect((await upload('ph-3', 0, png, 'image/png', staff)).status).toBe(403);
  });

  it('фото из чата попадает в новую заявку; чужой номер фото в событии не принимается', async () => {
    const a = (await upload('ev-a')).body.id;
    const foreign = (await upload('ev-x')).body.id;
    await send('r1', { text: 'течёт батарея Выдуманная 15 кв 7', attachments: [{ kind: 'image', fileId: a }, { kind: 'image', fileId: foreign }] }, 'ev-a');
    await replies();
    await press('r1', 'nophone');
    await press('r1', 'hz:no');
    expect(await said()).toContain('Фото: 1');
    await press('r1', 'send');
    expect(await said()).toContain('Заявка №1 зарегистрирована');
    task = (await t.admin.query(`select task_id as id from channel.task_links where org_id = $1`, [orgId])).rows[0].id;
    const talk = await talkOf();
    expect(talk).toMatchObject({ number: 1, waiting: false, rating: null, items: [{ from: 'resident', text: null, photos: [{ id: a, width: 40 }] }] });
    const file = await call('disp', 'GET', `/tasks/${task}/resident-messages/photos/${a}?size=small`);
    expect([file.status, file.headers!['content-type']]).toEqual([200, 'image/jpeg']);
    expect((await call('disp', 'GET', `/tasks/${task}/resident-messages/photos/${foreign}`)).status).toBe(404);
    expect((await call('stranger', 'GET', `/tasks/${task}/resident-messages`)).status).toBe(404);
    expect((await call('stranger', 'GET', `/tasks/${task}/resident-messages/photos/${a}`)).status).toBe(404);
  });

  it('неприложенные фото через неделю удаляются вместе с файлами', async () => {
    const dir = join(process.env.PHOTOS_DIR!, orgId, 'channel');
    const before = readdirSync(dir).length;
    await t.admin.query(`update channel.photos set created_at = now() - interval '8 days' where org_id = $1`, [orgId]);
    expect(await runPhotoCleanup(t.appPool)).toBeGreaterThanOrEqual(2);
    expect(readdirSync(dir).length).toBe(before - 2);
    expect(existsSync(join(dir, `${(await talkOf()).items[0].photos[0].id}.jpg`))).toBe(true);
  });
});

describe.skipIf(!url)('переписка по заявке', () => {
  it('вопрос сотрудника → ответ жителя в той же заявке, отметка «житель написал» и её снятие', async () => {
    expect((await call('disp', 'POST', `/tasks/${task}/resident-reply`, { text: 'Когда вы дома?' })).status).toBe(202);
    const q = await replies();
    expect(q[0]).toMatchObject({ text: 'По заявке № 1: Когда вы дома?', buttons: [[{ action: 'add:1' }]] });
    await send('r1', { text: 'после шести' });
    await send('r1', { text: 'код домофона 34' });
    expect(await said()).toContain('Добавил к заявке №1');
    const talk = await talkOf();
    expect(talk.waiting).toBe(true);
    expect(talk.items.slice(1)).toMatchObject([
      { from: 'staff', text: 'Когда вы дома?', authorName: 'Тест disp' }, { from: 'resident', text: 'после шести\nкод домофона 34', authorName: null }]);
    expect((await call('disp', 'GET', '/tasks?residentWaiting=true')).body.items.map((x: { id: string }) => x.id)).toEqual([task]);
    expect((await call('disp', 'POST', `/tasks/${task}/resident-messages/read`)).status).toBe(204);
    expect((await call('disp', 'GET', '/tasks?residentWaiting=true')).body.items).toEqual([]);
    expect((await t.admin.query(`select count(*)::int as n from core.tasks where org_id = $1`, [orgId])).rows[0].n).toBe(1);
  });

  it('чужую заявку дополнить и оценить нельзя', async () => {
    await press('r2', 'add:1');
    await send('r2', { text: 'я сосед' });
    await press('r2', 'rate:1:1');
    expect(await said()).toContain('Не нашёл такой заявки');
    expect((await talkOf()).items).toHaveLength(3);
    expect((await talkOf()).rating).toBeNull();
  });

  it('просьба связаться — одна, пока сотрудник не ответил', async () => {
    await press('r1', 'call:1');
    await press('r1', 'call:1');
    expect(await said()).toContain('уже видит');
    expect((await talkOf()).items.filter((i: { kind: string }) => i.kind === 'call_request')).toHaveLength(1);
    expect((await call('disp', 'GET', `/tasks/${task}`)).body.residentWaiting).toBe(true);
  });

  it('закрытие снимает отметку; низкая оценка со словами возвращает её; дополнить закрытую нельзя', async () => {
    const done = await call('disp', 'POST', `/tasks/${task}/resolve`, { kind: 'solved_by_phone', note: 'Перекрыли кран' });
    expect(done.body).toMatchObject({ status: 'closed', residentWaiting: false });
    await press('r1', 'add:1');
    expect(await said()).toContain('уже завершена');
    await press('r1', 'rate:1:2');
    await send('r1', { text: 'опять течёт' });
    expect(await said()).toContain('Записал');
    const talk = await talkOf();
    expect(talk).toMatchObject({ waiting: true, rating: { score: 2, comment: 'опять течёт' } });
    const { rows } = await t.admin.query(`select action, details from audit.journal where org_id = $1 and action like 'tasks.resident%'`, [orgId]);
    expect(rows.map((r) => r.action)).toContain('tasks.resident_rated');
    expect(JSON.stringify(rows)).not.toContain('течёт');
  });
});

describe.skipIf(!url)('слова о заявке без кнопок', () => {
  /** Заявка другого жителя, сразу в базе: как её подают, проверено выше. */
  async function linked(who: string, status: 'new' | 'closed'): Promise<{ id: string; number: number }> {
    const made = (await call('disp', 'POST', '/tasks', { workTypeId: leakId, title: 'Течь', address: { text: 'ул. Выдуманная, 15' } })).body;
    await t.admin.query(
      `insert into channel.task_links (task_id, org_id, channel, chat_id, resident_id, number, notified_status)
       select $1, $2, 'max', $3, r.id, $4, $5 from channel.residents r where r.org_id = $2 and r.external_id = $6`,
      [made.id, orgId, `chat-${who}`, made.number, status, who]);
    if (status === 'closed') await t.admin.query(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [made.id]);
    return made;
  }
  const messages = async (id: string) => (await call('disp', 'GET', `/tasks/${id}/resident-messages`)).body;

  it('просьба отменить доходит до диспетчера, отзыв остаётся у выполненной заявки, новых заявок нет', async () => {
    await send('r7', { text: 'меню' });
    await replies();
    const open = await linked('r7', 'new');
    await send('r7', { text: 'Отмените заявку, уже сделали сами' });
    expect(await said()).toContain(`Добавил к заявке №${open.number}`);
    expect(await messages(open.id)).toMatchObject({ waiting: true, items: [{ from: 'resident', text: 'Отмените заявку, уже сделали сами' }] });

    await send('r8', { text: 'меню' });
    await replies();
    const done = await linked('r8', 'closed');
    await send('r8', { text: 'Всё сделали, спасибо' });
    expect(await said()).toContain('Записал');
    expect(await messages(done.id)).toMatchObject({ waiting: false, rating: null });
    await send('r8', { text: 'Но грязь оставили' });
    await replies();
    await send('r8', { text: '4' });
    expect(await said()).toContain('Спасибо за оценку');
    expect(await messages(done.id)).toMatchObject({ waiting: true, rating: { score: 4 }, items: [{ text: 'Всё сделали, спасибо' }, { text: 'Но грязь оставили' }] });
    await t.admin.query(`update core.tasks set closed_at = now() - interval '4 days' where id = $1`, [done.id]);
    await send('r8', { text: 'пришли, но грязь оставили' });
    expect(await said()).not.toContain('Записал');
    expect((await messages(done.id)).items).toHaveLength(2);
  });
});

describe.skipIf(!url)('часы приёма', () => {
  it('настройка проверяется и сохраняется; приём закрыт — бот предупреждает', async () => {
    const day = { open: false, from: '08:00', to: '17:00' };
    const { body: s } = await call('admin', 'GET', '/settings');
    expect(s.botHours.mode).toBe('always');
    const workday = (new Date(Date.now() + 2 * 86_400_000).getUTCDay() + 6) % 7;
    const week = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d, i) => [d, { ...day, open: i === workday }]));
    const hours = { ...s.botHours, mode: 'schedule', timezone: 'UTC', week };
    expect((await call('admin', 'PATCH', '/settings', { botHours: { ...hours, timezone: 'Нигде/Там' } })).status).toBe(400);
    expect((await call('admin', 'PATCH', '/settings', { botHours: hours })).status).toBe(200);
    await send('r3', { text: 'течёт батарея' });
    expect(await said()).toMatch(/приём заявок закрыт\. Откроется .* в 8:00/);
  });
});
