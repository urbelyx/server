// Сообщения жителю о ходе заявки на настоящей базе: старая заявка не теряется за новыми, «тихие» молчат,
// возврат на доработку не повторяет «взята в работу», номер у жителя тот же, что у сотрудников.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { addLink } from '../repo/links.ts';
import { notifyStatuses } from '../service/notify.ts';

let t: TestDb;
let orgId: string;
let resident: string;
let service: string;
let worker: string;
const chat = 'chat-news';

const one = async (sql: string, args: unknown[]) => (await t.admin.query(sql, args)).rows[0];
const notify = (limit?: number) => withOrg(t.appPool, orgId, (db) => notifyStatuses(db, orgId, limit));
const setStatus = (id: string, status: string, resolution: string | null = null) =>
  t.admin.query(`update core.tasks set status = $2, resolution_kind = $3, assignee_id = coalesce(assignee_id, $4), updated_at = now() where id = $1`, [id, status, resolution, worker]);

/** Заявка жителя: задача и связь с диалогом, поданная days дней назад. */
async function request(days = 0, quiet = false): Promise<{ id: string; number: number }> {
  const task = await one(
    `insert into core.tasks (org_id, title, address, service_id, status, source_kind, due_at, received_at, created_at, quiet)
     values ($1, 'Течь', '{"text":"ул. Выдуманная, 15"}', $2, 'new', 'messenger', now(), now(), now() - make_interval(days => $3), $4) returning id, number::int`,
    [orgId, service, days, quiet],
  );
  const number = await withOrg(t.appPool, orgId, (db) => addLink(db, orgId, { taskId: task.id, channel: 'max', chatId: chat, residentId: resident }));
  expect(number).toBe(task.number);
  await t.admin.query(`update channel.task_links set created_at = now() - make_interval(days => $2) where task_id = $1`, [task.id, days]);
  return task;
}

/** Что ушло жителю с прошлого раза. */
async function news(): Promise<string[]> {
  const { rows } = await t.admin.query(`delete from channel.outbox where org_id = $1 returning text, created_at`, [orgId]);
  return rows.sort((a, b) => a.created_at - b.created_at).map((r) => r.text);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест новостей');
  service = (await t.api.call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual', isDefault: true })).body.id;
  worker = (await one(`select id from core.people where org_id = $1 limit 1`, [orgId])).id;
  resident = (await one(`insert into channel.residents (org_id, channel, external_id) values ($1, 'max', 'u-news') returning id`, [orgId])).id;
});
beforeEach(async () => {
  if (!url) return;
  await t.admin.query(`delete from channel.task_links where org_id = $1`, [orgId]);
  await news();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('сообщения о ходе заявки', () => {
  it('заявка, поданная 40 дней назад, не теряется за 210 новыми открытыми', async () => {
    const old = await request(40);
    for (let i = 0; i < 210; i++) await request();
    await setStatus(old.id, 'closed');
    expect(await notify()).toBe(1);
    expect(await news()).toEqual([expect.stringContaining(`Заявка №${old.number} (Течь) выполнена`)]);
    expect(await notify()).toBe(0);
  });

  it('новостей больше, чем за один проход, — остальные уходят в следующий, никто не получает дважды', async () => {
    const list = [];
    for (let i = 0; i < 5; i++) list.push(await request());
    for (const r of list) await setStatus(r.id, 'in_progress');
    expect([await notify(2), await notify(2), await notify(2), await notify(2)]).toEqual([2, 2, 1, 0]);
    const got = (await news()).map((x) => Number(/№(\d+)/.exec(x)![1])).sort((a, b) => a - b);
    expect(got).toEqual(list.map((r) => r.number));
  });

  it('«тихая» перенесённая заявка: ни работа, ни отмена, ни закрытие жителю не уходят', async () => {
    const quiet = await request(30, true);
    for (const s of ['in_progress', 'cancelled', 'closed']) {
      await setStatus(quiet.id, s);
      expect(await notify()).toBe(0);
    }
    expect(await news()).toEqual([]);
  });

  it('возврат на доработку: «взята в работу» один раз, потом «выполнена»', async () => {
    const r = await request();
    for (const s of ['assigned', 'in_progress', 'done', 'assigned', 'in_progress', 'done', 'closed']) {
      await setStatus(r.id, s);
      await notify();
    }
    expect(await news()).toEqual([
      `Заявка №${r.number} (Течь) взята в работу.`,
      expect.stringContaining(`Заявка №${r.number} (Течь) выполнена`),
    ]);
  });

  it('закрыта без выезда — так и пишем, а не «выполнена»; оценку работы не просим', async () => {
    const r = await request();
    await setStatus(r.id, 'closed', 'solved_by_phone');
    await notify();
    const { rows } = await t.admin.query(`select text, buttons from channel.outbox where org_id = $1`, [orgId]);
    expect(rows[0].text).toContain('закрыта без выезда мастера: вопрос решён по телефону');
    expect(JSON.stringify(rows[0].buttons)).not.toContain('rate:');
  });
});
