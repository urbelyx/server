// Что помощник получает о заявках без вида работ. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { queueKit, type QueueKit } from '../../../testing/queue-kit.ts';
import { issueAgentKey } from '../../auth/index.ts';

let q: QueueKit;
let ai: string;
beforeAll(async () => {
  if (!url) return;
  q = await queueKit('Тест подсказок по заявкам');
  ai = (await issueAgentKey(q.k.t.appPool, q.k.orgId, 'помощник', 'assistant')).token;
});
afterAll(async () => q?.k.close());
const ask = (after = 0, key = ai) => q.k.t.api.raw('GET', `/ai/tasks?after=${after}`, undefined, key);
const switchTo = (on: boolean) => q.k.sql('update core.org_settings set ai_suggestions = $2 where org_id = $1', [q.k.orgId, on]);
const task = async (text: string, known = false) => {
  const r = await q.k.call('duty', 'POST', '/tasks', { workTypeId: q.k.ids.wt, title: 'Со слов жителя', description: text, address: { text: 'ул. Выдуманная, 15' } });
  if (!known) await q.k.sql('update core.tasks set work_type_id = null where id = $1', [r.body.id]);
  return r.body as { id: string; number: number };
};

describe.skipIf(!url)('заявки для помощника', () => {
  it('[9-1] галочка выключена — ничего; включена — слова без личного, по одному разу, без известных', async () => {
    const t = await task('Гудит в стене, звоните +7 900 123-45-67, Петрова Анна Сергеевна');
    await task('Шумит труба в ванной', true);
    await switchTo(false);
    expect((await ask()).body).toEqual({ items: [], workTypes: [], next: 0 });
    await switchTo(true);
    const got = (await ask()).body;
    expect(got.items).toHaveLength(1);
    expect(got.items[0].taskId).toBe(t.id);
    expect(got.items[0].text).toContain('Гудит в стене');
    expect(JSON.stringify(got)).not.toMatch(/123-45|Петров|Анна|Выдуманная/);
    expect(got.workTypes.map((w: { id: string }) => w.id)).toContain(q.k.ids.wt);
    expect(got.next).toBe(t.number);
    expect((await ask(got.next)).body.items).toEqual([]);
  });

  it('[9-2] подсказка создана — диспетчер её видит, заявка второй раз не отдаётся; чужим ключом не взять', async () => {
    const [one] = (await ask()).body.items;
    const made = await q.k.t.api.raw('POST', '/ai/suggestions', { taskId: one.taskId, kind: 'work_type', workTypeId: q.k.ids.wt }, ai);
    expect(made.body.created).toBe(true);
    expect((await q.k.call('duty', 'GET', '/ai/suggestions')).body.items).toMatchObject([{ taskId: one.taskId }]);
    expect((await ask()).body.items).toEqual([]);
    expect((await ask(0, q.bot)).status).toBe(403);
  });
});
