// Сообщения, которые ядро не разобрало: кто их видит, как их закрывают, что при этом узнаёт житель. Данные выдуманные.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { url } from '../../../testing/db.ts';
import type { Resident } from '../../../testing/resident.ts';
import { takeLoosePhotos } from '../repo/photos.ts';
import { recoverIncoming } from '../service/incoming.ts';
import { BROKEN, queueKit, type QueueKit } from '../../../testing/queue-kit.ts';

process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'unparsed-photos-'));
let q: QueueKit;
let n = 0;
beforeAll(async () => {
  if (!url) return;
  q = await queueKit('Тест неразобранных сообщений');
  await q.k.call('admin', 'PUT', '/reference/topics/emergency_phones', { title: 'Телефоны', answer: 'Диспетчерская: 0-00-00', status: 'agreed', buttons: [] });
});
afterEach(async () => void (await q?.breakTasks(false)));
afterAll(async () => q?.k.close());

const raw = (event: object) => q.k.t.api.raw('POST', '/channel/events', event, q.bot);
const base = (chat: string) => ({ eventId: `raw-${++n}`, channel: 'max', kind: 'message', chat: { id: chat, kind: 'dialog' }, sender: { id: chat, name: 'Тест Житель' }, sentAt: new Date().toISOString() });
const close = (id: string, body: object = { reason: 'no_work' }, who = 'duty') => q.k.call(who, 'POST', `/resident-messages/unparsed/${id}/close`, body);
const items = async (who?: string) => (await q.unparsed(who)).body.items as { id: string; text: string | null }[];
const newTask = async () => {
  const r = await q.k.call('duty', 'POST', '/tasks', { workTypeId: q.k.ids.wt, title: 'Со слов жителя', address: { text: 'ул. Выдуманная, 15' } });
  expect(r).toMatchObject({ status: 201 });
  return r.body;
};
/** Обычные слова, которые программа не разобрала до конца. */
async function given(p: Resident, extra: object = {}): Promise<string> {
  await p.send({ text: 'Капает кран', ...extra });
  await q.k.sql(`update channel.dialogs set state = '{"step":"address","draft":{"problem":5}}' where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId]);
  await q.again();
  for (let i = 0; i < 4; i += 1) await p.read();
  await q.k.sql(`update channel.dialogs set state = '{}' where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId]);
  return (await items()).at(-1)!.id;
}

describe.skipIf(!url)('как закрывают', () => {
  it('[5-12] диспетчер завёл заявку: житель узнал её номер, слова и снимок в переписке, в очереди слов больше нет, второй раз не закрыть', async () => {
    const p = q.someone();
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#888' } }).png().toBuffer();
    const eventId = 'with-photo';
    const photo = await q.k.t.api.app.inject({
      method: 'POST', url: `/channel/photos?channel=max&eventId=${eventId}&index=0`, payload: png, headers: { authorization: `Bearer ${q.bot}`, 'content-type': 'image/png' } });
    const id = await given(p, { eventId, attachments: [{ kind: 'image', fileId: photo.json().id }] });
    expect(await items()).toMatchObject([{ id, text: 'Капает кран', photos: 1, reason: 'failed', attempts: 4, danger: false }]);
    expect(await q.k.run()).toContain('duty:unparsed');
    // Снимок ждёт человека дольше недели.
    await q.k.sql(`update channel.photos set created_at = now() - interval '8 days'`);
    expect(await withOrg(q.k.t.appPool, q.k.orgId, (db) => takeLoosePhotos(db, 7))).toEqual([]);
    const task = await newTask();
    expect((await close(id, { taskId: task.id })).status).toBe(204);
    expect(await p.read()).toContain(`Заявка №${task.number} зарегистрирована`);
    const talk = (await q.k.call('duty', 'GET', `/tasks/${task.id}/resident-messages`)).body;
    expect(talk).toMatchObject({ number: task.number, items: [{ text: 'Капает кран', photos: [{ id: photo.json().id }] }] });
    expect(await q.row(p.chat)).toMatchObject([{ state: 'closed', payload: null }]);
    expect(await close(id)).toMatchObject({ status: 409, body: { code: 'already_closed' } });
    expect((await q.k.sql(`select end_reason from core.signals where subject_id = $1`, [id])).rows).toEqual([{ end_reason: 'task_created' }]);
    // Следующее его сообщение программа разбирает как обычно.
    await p.send({ text: 'Пахнет газом' });
    expect(await p.tasks()).toHaveLength(2);
  });

  it('[5-13] заявку другого жителя к сообщению не привязать; без заявки закрыть можно', async () => {
    const [a, b] = [q.someone(), q.someone()];
    const [first, second] = [await given(a), await given(b)];
    const task = await newTask();
    expect((await close(first, { taskId: task.id })).status).toBe(204);
    expect(await close(second, { taskId: task.id })).toMatchObject({ status: 409, body: { code: 'already_linked' } });
    expect((await close(second)).status).toBe(204);
    expect((await b.read()).match(/зарегистрирована/g)).toHaveLength(1);
    expect(await items()).toEqual([]);
  });

});

describe.skipIf(!url)('кто видит и что происходит с повторами', () => {
  it('[5-14] начальник службы видит пустой список и закрыть не может, рабочему — отказ', async () => {
    const id = await given(q.someone());
    expect((await q.unparsed('chief')).body).toEqual({ items: [], waiting: { count: 0, oldestAt: null } });
    expect((await close(id, undefined, 'chief')).status).toBe(404);
    expect((await q.unparsed('worker')).status).toBe(403);
    expect((await close('00000000-0000-4000-8000-000000000000')).status).toBe(404);
    await close(id);
  });

  it('[5-15] диспетчер прочитал опасное, пока ядро ещё пробует: повторов больше нет', async () => {
    const p = q.someone();
    await q.breakTasks(true);
    await p.send({ text: `Пахнет газом, ${BROKEN}` });
    const [m] = await items();
    expect((await close(m!.id)).status).toBe(204);
    await q.breakTasks(false);
    await q.again(2);
    expect(await p.tasks()).toEqual([]);
  });

  it('[5-16] закрыл слова, которые бот ещё держит в разговоре: остальные слова ждут дальше', async () => {
    const p = q.someone();
    await p.send({ text: 'Первые слова' });
    await p.send({ text: 'Капает кран' });
    await q.k.sql(`update channel.events set urgent = true, error = 'failed', attempts = 1 where org_id = $2 and chat_id = $1 and payload->>'text' = 'Первые слова'`, [p.chat, q.k.orgId]);
    const [m] = await items();
    expect((await close(m!.id)).status).toBe(204);
    expect((await q.k.sql('select pending, process_after is not null as waits from channel.dialogs where org_id = $2 and chat_id = $1', [p.chat, q.k.orgId])).rows).toEqual([{ pending: ['Капает кран'], waits: true }]);
  });
});

describe.skipIf(!url)('форма, которой ядро не знает', () => {
  it('[5-17] бот новее ядра: сообщение записано, его видит человек', async () => {
    const e = { ...base('newer'), kind: 'voice_note', text: 'Пахнет газом' };
    expect(await raw(e)).toMatchObject({ status: 202, body: { accepted: true, duplicate: false } });
    expect(await raw(e)).toMatchObject({ status: 202, body: { duplicate: true } });
    const [m] = await items();
    expect(m).toMatchObject({ text: 'Пахнет газом', about: 'message', reason: 'bad_form', danger: true, residentName: 'Тест Житель' });
    expect(await q.k.run()).toContain('duty:unparsed');
    const task = await newTask();
    expect((await close(m!.id, { taskId: task.id })).status).toBe(204);
    expect((await q.k.sql('select 1 from channel.task_links where org_id = $2 and chat_id = $1', ['newer', q.k.orgId])).rowCount).toBe(1);
  });

  it('[5-24] ядро обновили, и форма ему теперь знакома: после запуска сообщение разбирается само, сигнал снят', async () => {
    await raw({ ...base('known-later'), kind: 'voice_note', text: 'Пахнет газом' });
    await q.k.sql(`update channel.events set payload = jsonb_set(payload, '{kind}', '"message"') where org_id = $1 and chat_id = 'known-later'`, [q.k.orgId]);
    await recoverIncoming(q.k.t.appPool);
    await q.job();
    expect(await q.row('known-later')).toMatchObject([{ state: 'done', payload: null }]);
    expect(await items()).toEqual([]);
  });

  it.each([['пусто', {}], ['не те виды', { eventId: 5, chat: 'x', text: ['а'], sentAt: 'вчера', attachments: 7 }], ['без отправителя', { ...base('no-sender'), sender: undefined, text: 'Слова\u0000' }]])(
    '[5-18] %s — ответ 202, список открывается, закрыть можно', async (_, event) => {
      expect((await raw(event)).status).toBe(202);
      const [m] = await items();
      expect(m).toMatchObject({ reason: 'bad_form' });
      expect((await close(m!.id)).status).toBe(204);
    });

  it('[5-19] код входа сотрудника в списке не показывается; слова из домового чата незнакомой формы не хранятся', async () => {
    await raw({ ...base('code'), kind: 'новое', text: '/start секрет' });
    expect((await items())[0]).toMatchObject({ text: null, about: 'started' });
    await close((await items())[0]!.id);
    const group = { ...base('house'), chat: { id: 'house', kind: 'group' }, kind: 'новое', text: 'Слова соседей' };
    expect((await raw(group)).status).toBe(202);
    expect((await q.k.sql('select state, payload from channel.events where event_id = $1', [group.eventId])).rows).toEqual([{ state: 'done', payload: null }]);
  });

  it('[5-20] сломалось всё разом: сигналов об обычных сообщениях не больше десяти, об опасных — о каждом', async () => {
    for (let i = 0; i < 14; i += 1) await raw({ ...base(`many-${i}`), kind: 'новое', text: i < 2 ? 'Пахнет газом' : 'Капает кран' });
    const { rows } = await q.k.sql(`select count(*)::int as n from core.signals where org_id = $1 and kind = 'unparsed' and ended_at is null`, [q.k.orgId]);
    expect([rows[0].n, (await items()).length]).toEqual([12, 14]);
  });
});

describe.skipIf(!url)('памятка на случай, когда ядро молчит', () => {
  it('[5-21] в ней телефоны, согласованные организацией, и нет обещаний', async () => {
    const { status, body } = await q.k.t.api.raw('GET', '/channel/memo', undefined, q.bot);
    expect(status).toBe(200);
    expect(body.text).toMatch(/^Программа сейчас не отвечает, ваше сообщение пока никто не прочитал\./);
    expect(body.text).toContain('112, газ 104');
    expect(body.text).toContain('Диспетчерская: 0-00-00');
    expect((await q.k.call('worker', 'GET', '/channel/memo')).status).toBe(403);
  });
});
