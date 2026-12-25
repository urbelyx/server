// Сбой в разборе одного диалога не оставляет без ответа остальных жителей. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let orgId = '';
let bot = '';
let n = 0;
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест сбоя в диалоге');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
});
afterAll(async () => t?.close());

const say = async (who: string, text: string) => {
  const event = {
    eventId: `one-broken-${++n}`, channel: 'max', kind: 'message', chat: { id: who, kind: 'dialog' }, sender: { id: who, name: 'Тест Житель' }, text, sentAt: new Date().toISOString(),
  };
  expect((await t.api.raw('POST', '/channel/events', event, bot)).status).toBe(202);
};
/** Пауза «житель дописывает» прошла; первым на очереди — тот, кто написал раньше. */
const pauseOver = () => t.admin.query(
  `update channel.dialogs set process_after = process_after - interval '2 minutes' where org_id = $1 and process_after is not null`, [orgId]);
async function answered(): Promise<string[]> {
  await pauseOver();
  const res = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  expect(res.status).toBe(200);
  return (res.body.items as { chatId: string }[]).map((m) => m.chatId).sort();
}
const state = (who: string, value: string) => t.admin.query(`update channel.dialogs set state = $3::jsonb where org_id = $1 and chat_id = $2`, [orgId, who, value]);

describe.skipIf(!url)('сбой в одном диалоге', () => {
  it('[4-F3] остальные получают ответ, слова первого ждут и разбираются, когда сбой прошёл; в сообщении о сбое нет ни слов, ни имени', async () => {
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      await say('broken', 'капает кран');
      await state('broken', '{"step":"address","draft":{"problem":5}}');
      await say('fine', 'капает кран');
      expect(await answered()).toEqual(['fine']);
      expect(log.mock.calls.map(([line]) => String(line))).toEqual([expect.stringMatching(/^Диалог [0-9a-f-]{36}: разбор не удался \(TypeError\), повтор через минуту\n$/)]);
    } finally {
      log.mockRestore();
    }
    expect((await t.admin.query(`select pending, process_after > now() + interval '30 seconds' as later from channel.dialogs where org_id = $1 and chat_id = 'broken'`, [orgId])).rows)
      .toEqual([{ pending: ['капает кран'], later: true }]);
    await state('broken', '{}');
    expect(await answered()).toContain('broken');
  });
});
