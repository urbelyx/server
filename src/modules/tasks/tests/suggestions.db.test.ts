import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Подсказки помощника и ответ жителю: обе функции за галочками организации (по умолчанию выключены).
let t: TestDb;
let orgId: string;
let ai: string;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const propose = (body: object) => t.api.raw('POST', '/ai/suggestions', body, ai);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест подсказок');
  ai = (await issueAgentKey(t.appPool, orgId, 'помощник', 'assistant')).token;
  ids.zheu = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual' })).body.id;
  ids.other = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 2', deliveryMode: 'manual' })).body.id;
  await person('chief', ['chief'], [{ serviceId: ids.zheu, position: 'chief' }]);
  await person('chief2', ['chief'], [{ serviceId: ids.other, position: 'chief' }]);
  await person('dispatcher', ['dispatcher'], []);
  ids.lift = (await call('admin', 'POST', '/work-types', { code: 'lift', title: 'Лифт', dueMinutes: 120, serviceId: ids.zheu })).body.id;
  ids.leak = (await call('admin', 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 60, serviceId: ids.zheu })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('подсказки помощника', () => {
  it('выключено — помощник получает 409, люди видят пустой список; человек не может предлагать', async () => {
    const task = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.lift, title: 'Вода в лифте', address: { text: 'ул. Первая, 1' } })).body;
    ids.task = task.id;
    expect((await propose({ taskId: task.id, kind: 'work_type', workTypeId: ids.leak })).body.code).toBe('ai_suggestions_disabled');
    expect((await call('dispatcher', 'GET', '/ai/suggestions')).body.items).toEqual([]);
    expect((await call('dispatcher', 'POST', '/ai/suggestions', { taskId: task.id, kind: 'work_type', workTypeId: ids.leak })).status).toBe(403);
  });

  it('предложить один раз; видит тот, кто распределяет; «Да» меняет вид работ от имени человека', async () => {
    await call('admin', 'PATCH', '/settings', { aiSuggestions: true });
    const p = await propose({ taskId: ids.task, kind: 'work_type', workTypeId: ids.leak, reason: 'в тексте «вода»' });
    expect(p.body.created).toBe(true);
    expect((await propose({ taskId: ids.task, kind: 'work_type', workTypeId: ids.leak })).body.created).toBe(false);
    expect((await propose({ taskId: ids.task, kind: 'work_type', workTypeId: ids.lift })).body.created).toBe(false);
    const list = (await call('dispatcher', 'GET', '/ai/suggestions')).body.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ taskId: ids.task, text: 'Сменить вид работ «Лифт» на «Течь»?', reason: 'в тексте «вода»', acceptLabel: 'Да' });
    expect((await call('chief2', 'GET', '/ai/suggestions')).body.items).toEqual([]);
    expect((await call('chief', 'GET', `/tasks/${ids.task}/ai-suggestions`)).body.items).toHaveLength(1);
    const d = await call('chief', 'POST', `/ai/suggestions/${p.body.id}/decision`, { decision: 'accept' });
    expect(d.body).toEqual({ status: 'accepted' });
    expect((await call('chief', 'GET', `/tasks/${ids.task}`)).body.workTypeId).toBe(ids.leak);
    expect((await call('dispatcher', 'POST', `/ai/suggestions/${p.body.id}/decision`, { decision: 'reject' })).body.code).toBe('already_decided');
  });

  it('«Нет» — больше не предлагается; задачу изменили — подсказка устарела', async () => {
    const back = await propose({ taskId: ids.task, kind: 'work_type', workTypeId: ids.lift });
    expect((await call('dispatcher', 'POST', `/ai/suggestions/${back.body.id}/decision`, { decision: 'reject' })).body).toEqual({ status: 'rejected' });
    expect((await propose({ taskId: ids.task, kind: 'work_type', workTypeId: ids.lift })).body.created).toBe(false);
    const task = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.lift, title: 'Лифт', address: { text: 'ул. Первая, 2' } })).body;
    const s = await propose({ taskId: task.id, kind: 'work_type', workTypeId: ids.leak });
    await call('dispatcher', 'POST', `/tasks/${task.id}/cancel`, { reason: 'дубль' });
    expect((await call('dispatcher', 'POST', `/ai/suggestions/${s.body.id}/decision`, { decision: 'accept' })).body).toEqual({ status: 'outdated' });
  });
});

describe.skipIf(!url)('ответ жителю', () => {
  it('выключено — 409; не из чата — 409; из чата — в очередь бота и журнал', async () => {
    const path = `/tasks/${ids.task}/resident-reply`;
    expect((await call('dispatcher', 'POST', path, { text: 'Мастер придёт завтра' })).body.code).toBe('resident_replies_disabled');
    await call('admin', 'PATCH', '/settings', { residentReplies: true });
    expect((await call('dispatcher', 'POST', path, { text: 'Мастер придёт завтра' })).body.code).toBe('no_resident_chat');
    const r = await t.admin.query<{ id: string }>(
      `insert into channel.residents (org_id, channel, external_id) values ($1, 'max', $2) returning id`, [orgId, `r-${Date.now()}`]);
    await t.admin.query(`insert into channel.task_links (task_id, org_id, channel, chat_id, resident_id, number) values ($1, $2, 'max', 'chat-r', $3, 7)`,
      [ids.task, orgId, r.rows[0]!.id]);
    expect((await call('chief2', 'POST', path, { text: 'чужая' })).status).toBe(404);
    const ok = await call('dispatcher', 'POST', path, { text: 'Мастер придёт завтра' });
    expect([ok.status, ok.body]).toEqual([202, { queued: true }]);
    const out = await t.admin.query(`select text from channel.outbox where org_id = $1 and chat_id = 'chat-r'`, [orgId]);
    expect(JSON.stringify(out.rows)).toContain('По заявке № 7: Мастер придёт завтра');
  });
});
