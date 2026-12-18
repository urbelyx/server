import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let token: string;
let orgId: string;
const ids: Record<string, string> = {};
const admin = (m: string, p: string, b?: unknown) => t.api.call('admin', m, p, b);
const minAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const call = (externalId: string, topicCode: string, extra: object = {}) => ({
  externalId, receivedAt: minAgo(30), topicCode, topicText: `Тема ${topicCode}`, address: { text: 'ул. Выдуманная, 1' },
  state: 'transferred', ...extra,
});

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест тем');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.def = (await admin('POST', '/services', { title: 'ЖЭУ', deliveryMode: 'via_master', isDefault: true })).body.id;
  ids.el = (await admin('POST', '/services', { title: 'Электрики', deliveryMode: 'via_master' })).body.id;
  ids.light = (await admin('POST', '/work-types', { code: 'light', title: 'Нет света', dueMinutes: 90, serviceId: ids.el })).body.id;
  const items = [call('c1', 'ЭЛ'), call('c2', 'эл '), call('c3', 'ТЕЧЬ'), call('c4', 'ЭЛ', { routedTo: 'АДС' })];
  await t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: minAgo(1), items }, token);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('нераспознанные темы', () => {
  it('список тем не из словаря, самые частые сверху', async () => {
    const r = await admin('GET', '/integration/topic-codes/unknown');
    expect(r.status).toBe(200);
    expect(r.body.items.map((x: { calls: number; openTasks: number }) => [x.calls, x.openTasks])).toEqual([[3, 3], [1, 1]]);
    expect(r.body.items[0]).toMatchObject({ connector: 'accounting', topicText: expect.stringMatching(/^Тема эл/i) });
  });

  it('словарь без галочки задачи не трогает; с галочкой — вид работ, служба и срок заново', async () => {
    const dict = { items: [{ connector: 'accounting', topicCode: 'ЭЛ', workTypeId: ids.light }] };
    expect((await admin('PUT', '/integration/topic-codes', dict)).body.applied).toBeUndefined();
    const r = await admin('PUT', '/integration/topic-codes?applyToOpen=true', dict);
    expect(r.body.applied).toBe(3);
    const { rows } = await t.admin.query(
      `select t.work_type_id, t.service_id, t.needs_attention, t.due_at, t.received_at from integration.calls c
       join core.tasks t on t.id = c.task_id where c.org_id = $1 and c.topic_code <> 'ТЕЧЬ'`, [orgId]);
    for (const x of rows) {
      expect(x).toMatchObject({ work_type_id: ids.light, service_id: ids.el, needs_attention: false });
      expect(x.due_at.getTime() - x.received_at.getTime()).toBe(90 * 60_000);
    }
    const left = (await admin('GET', '/integration/topic-codes/unknown')).body.items;
    expect(left.map((x: { topicCode: string }) => x.topicCode)).toEqual(['ТЕЧЬ']);
  });
});

