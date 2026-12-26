// Одна заявка проходит все роли через договор: житель (бот) → диспетчер → начальник → работник → начальник → житель.
// Та же цепочка на настоящих программах (бот, панель, приложение) — urbelyx/infra, chain/run.sh.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { notifyStatuses } from '../service/notify.ts';

process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'chain-'));
let t: TestDb;
let orgId: string;
let bot: string;
let n = 0;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const send = (extra: object) => t.api.raw('POST', '/channel/events', {
  eventId: `c${++n}`, channel: 'max', kind: 'message', chat: { id: 'chain', kind: 'dialog' }, sender: { id: 'chain-u', name: 'Тест Житель' },
  sentAt: new Date().toISOString(), ...extra,
}, bot);

/** Всё, что бот сейчас отправит жителю: разбор после паузы, новости о заявке, очередь по порядку. */
async function toResident(): Promise<string[]> {
  await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [orgId]);
  await withOrg(t.appPool, orgId, (db) => notifyStatuses(db, orgId));
  const { items } = (await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot)).body;
  for (const m of items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return items.length > 0 ? [...items.map((m: { text: string }) => m.text), ...(await toResident())] : [];
}

async function person(name: string, roles: string[], position?: string) {
  const memberships = position ? [{ serviceId: ids.area, position }] : [];
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', ids[name], name);
}

async function photo(who: string, taskId: string) {
  await call(who, 'GET', '/me');
  const token = (t.api as unknown as { tokens: Map<string, string> }).tokens.get(who);
  const payload = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#88aacc' } }).jpeg().toBuffer();
  return t.api.app.inject({ method: 'POST', url: `/tasks/${taskId}/photos`, payload, headers: { authorization: `Bearer ${token}`, 'content-type': 'image/jpeg' } });
}

const act = async (who: string, action: string, body: object, status: string) => {
  const r = await call(who, 'POST', `/tasks/${ids.task}/${action}`, body);
  expect([action, r.status, r.body.status]).toEqual([action, 200, status]);
};

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест цепочки');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await call('admin', 'POST', '/services', { title: 'Диспетчерская', deliveryMode: 'manual', isDefault: true });
  ids.area = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'via_master' })).body.id;
  await person('cd', ['dispatcher']);
  await person('cc', ['chief'], 'chief');
  await person('cw', ['worker'], 'worker');
  ids.leak = (await call('admin', 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 120 })).body.id;
  await call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'pipe_leak', workTypeId: ids.leak }] });
  const house = { externalId: 'h1', address: { text: 'ул. Выдуманная, 15', street: 'Выдуманная', number: '15' }, active: true };
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: [house] }, agent);
  const houseId = (await t.admin.query(`select id from core.houses where org_id = $1`, [orgId])).rows[0].id;
  await call('admin', 'PUT', '/houses/services', { items: [{ houseId, serviceId: ids.area }] });
  // Есть заявки не из чата: номер у жителя всё равно должен быть общим с сотрудниками.
  for (const x of [1, 2, 3]) await call('cd', 'POST', '/tasks', { workTypeId: ids.leak, title: 'Течь', address: { text: `ул. Другая, ${x}` } });
});
afterAll(async () => t?.close());

describe.skipIf(!url)('цепочка заявки', () => {
  it('житель подаёт заявку; диспетчер находит её по номеру, который знает житель', async () => {
    await send({ text: 'течёт батарея, Выдуманная 15 кв 7' });
    await toResident();
    await send({ contact: { phone: '+79000000001', verified: true } });
    await send({ kind: 'button', button: 'hz:no' });
    await toResident();
    await send({ kind: 'button', button: 'send' });
    const number = /Заявка №(\d+) зарегистрирована/.exec((await toResident()).join('\n'))![1];
    const found = (await call('cd', 'GET', `/tasks?q=${encodeURIComponent(`№${number}`)}`)).body.items;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      number: 4, source: { kind: 'messenger' }, status: 'new', serviceId: ids.area, workTypeId: ids.leak,
      applicantPhone: '+79000000001', address: { text: 'ул. Выдуманная, 15', premise: '7' },
    });
    ids.task = found[0].id;
  });

  it('назначение, работа, фото и отчёт, возврат, повторный отчёт, подтверждение — житель узнаёт о каждом важном шаге один раз', async () => {
    await act('cc', 'assign', { assigneeId: ids.cw }, 'assigned');
    expect(await toResident()).toEqual([]);
    await act('cw', 'start', {}, 'in_progress');
    expect(await toResident()).toEqual(['Заявка №4 (Течь) взята в работу.']);
    expect((await photo('cw', ids.task!)).statusCode).toBe(201);
    await act('cw', 'complete', { note: 'Подтянул гайку' }, 'done');
    await act('cc', 'return', { reason: 'Ещё капает' }, 'assigned');
    await act('cw', 'start', {}, 'in_progress');
    await act('cw', 'complete', { note: 'Заменил прокладку' }, 'done');
    expect(await toResident()).toEqual([]);
    expect((await call('cc', 'GET', `/tasks/${ids.task}`)).body).toMatchObject({ photoCount: 1, resultNote: 'Заменил прокладку' });
    await act('cc', 'confirm', {}, 'closed');
    expect(await toResident()).toEqual([expect.stringMatching(/^Заявка №4 \(Течь\) выполнена/)]);
    expect(await toResident()).toEqual([]);
    await send({ kind: 'button', button: 'my' });
    expect((await toResident())[0]).toContain('№4 — Течь (ул. Выдуманная, 15): выполнена');
  });
});
