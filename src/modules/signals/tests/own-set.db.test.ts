// Свой набор сообщений через настоящее ядро: npm run danger:check -- файл (scripts/danger-check/README.md). Без файла пропускается.
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSet, reportOf, type Result, type Said, type Scenario } from '../../../testing/danger-set.ts';
import { url } from '../../../testing/db.ts';
import type { Resident } from '../../../testing/resident.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { botKit, type BotKit } from './bot-kit.ts';

const file = process.env.DANGER_SET;
let b: BotKit;
let ai = '';
let n = 0;
beforeAll(async () => {
  if (!url || !file) return;
  b = await botKit('Проверка своего набора');
  ai = (await issueAgentKey(b.k.t.appPool, b.k.orgId, 'помощник', 'assistant')).token;
  await b.k.call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ПРОЧЕЕ', workTypeId: b.k.ids.wt }] });
});
afterAll(async () => b?.k.close());

/** Идущие и прошлые опасности этих заявок. «Много обращений по дому» — не из слов, сюда не входит. */
const kindsOf = async (tasks: string[]): Promise<string[]> => (await b.k.sql(
  `select distinct d.kind from core.dangers d join core.danger_reports r on r.danger_id = d.id where r.task_id = any($1::uuid[]) and d.kind <> 'requests'`, [tasks])).rows.map((r) => r.kind);

const later = async (tasks: string[], hours: number) => {
  const back = `- make_interval(hours => $2)`;
  await b.k.sql(`update core.tasks set received_at = received_at ${back} where id = any($1::uuid[])`, [tasks, hours]);
  await b.k.sql(`update core.task_notes set created_at = created_at ${back} where task_id = any($1::uuid[])`, [tasks, hours]);
  await b.k.sql(`update channel.task_messages set created_at = created_at ${back} where task_id = any($1::uuid[])`, [tasks, hours]);
};

/** Запись работника, а пока заявка у диспетчера без адреса — его дополнение к описанию. */
const note = async (id: string, text: string) => {
  const task = await b.k.task(id);
  const given = task.status !== 'new' || (await b.k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: b.k.ids.worker })).status === 200;
  const r = given ? await b.k.call('worker', 'POST', `/tasks/${id}/notes`, { text })
    : await b.k.call('duty', 'PATCH', `/tasks/${id}`, { description: `${task.description}\n${text}`, expectedVersion: task.version });
  if (r.status >= 300) throw new Error(`Запись не принята: ${JSON.stringify(r.body)}`);
};

/** Помощник на каждый вопрос отвечает ошибкой. */
async function fail(): Promise<void> {
  const { items } = (await b.k.t.api.raw('GET', '/ai/requests?wait=0', undefined, ai)).body as { items: { id: string }[] };
  for (const x of items) await b.k.t.api.raw('POST', `/ai/requests/${x.id}/answer`, { ok: false, error: 'timeout' }, ai);
}

/** Ответ бота. Непонятное ядро сначала отдаёт помощнику: получив ошибку, отвечает само. */
const heard = async (who: Resident): Promise<string> => {
  const first = await who.read();
  await fail();
  return `${first}\n${await who.read()}`.trim();
};

const idsOf = async (who: Resident): Promise<string[]> => (await who.tasks()).map((t: { id: string }) => t.id);

async function bot(s: Scenario): Promise<Omit<Result, 'way'>> {
  const who = b.someone();
  let answer = '';
  for (const [i, m] of s.messages.entries()) {
    const ids = await idsOf(who);
    if (m.pauseHours) await later(ids, m.pauseHours);
    if (m.from === 'staff' && ids.length) await note(ids.at(-1)!, m.text);
    else {
      await who.send({ text: m.text });
      answer = await heard(who);
    }
    const kinds = await kindsOf(await idsOf(who));
    if (kinds.length) return { scenario: s, kinds: await finish(who, s.messages.slice(i + 1)), at: i + 1, fate: '' };
  }
  const asks = /опасност|угроз/iu.test(answer);
  const complaint = asks || /адрес|дом|квартир|телефон/iu.test(answer);
  return { scenario: s, kinds: [], at: null, fate: asks ? 'бот спросил об опасности' : complaint ? 'принято как жалоба' : 'не понято как жалоба' };
}
/** Тревога уже есть; дальше важны только виды из остальных сообщений. */
async function finish(who: Resident, rest: Said[]): Promise<string[]> {
  for (const m of rest) await who.text(m.text);
  return kindsOf(await idsOf(who));
}

async function call(s: Scenario): Promise<Omit<Result, 'way'>> {
  const [first, ...rest] = s.messages;
  const externalId = `own-${(n += 1)}`;
  const item = { externalId, receivedAt: new Date().toISOString(), topicCode: 'ПРОЧЕЕ', text: first!.text, address: { text: `ул. Наборная, ${n}` }, state: 'transferred' };
  const r = await b.k.t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items: [item] }, b.agent);
  if (r.body.created !== 1) throw new Error(`Звонок не принят: ${JSON.stringify(r.body)}`);
  const id = (await b.k.sql(`select task_id as id from integration.calls where org_id = $1 and external_id = $2`, [b.k.orgId, externalId])).rows[0].id as string;
  let at = (await kindsOf([id])).length ? 1 : null;
  for (const [i, m] of rest.entries()) {
    if (m.pauseHours) await later([id], m.pauseHours);
    await note(id, m.text);
    if (at === null && (await kindsOf([id])).length) at = i + 2;
  }
  return { scenario: s, kinds: await kindsOf([id]), at, fate: at ? '' : 'заявка без тревоги, решает диспетчер' };
}

async function all(set: Scenario[], way: string, run: (s: Scenario) => Promise<Omit<Result, 'way'>>): Promise<Result[]> {
  const out: Result[] = [];
  for (const [i, scenario] of set.entries()) {
    // Прежние ошибки помощнику не в счёт: иначе ядро перестало бы его спрашивать.
    if (i % 5 === 0) await b.k.sql(`delete from channel.ai_requests where org_id = $1`, [b.k.orgId]);
    out.push({ ...await run(scenario), way });
  }
  return out;
}

describe.skipIf(!url || !file)('свой набор', () => {
  it('прошёл через бота и звонок, без помощника и с его ошибками', async () => {
    const set = readSet(file!);
    const results: Result[] = [];
    for (const residentAi of [false, true]) {
      const { body } = await b.k.call('admin', 'PATCH', '/settings', { residentAi });
      expect(body.residentAi).toBe(residentAi);
      const mode = residentAi ? 'помощник (ИИ) отвечает ошибкой' : 'без помощника (ИИ)';
      results.push(...await all(set, `бот, ${mode}`, bot), ...await all(set, `звонок, ${mode}`, call));
    }
    writeFileSync(process.env.DANGER_REPORT ?? 'danger-report.txt', reportOf(results, Boolean(process.env.DANGER_SHOW)));
    expect(results).toHaveLength(set.length * 4);
  }, 1_800_000);
});
