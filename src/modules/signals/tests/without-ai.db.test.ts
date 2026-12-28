// Тревога не зависит от помощника (ИИ): он не отвечает, тормозит, вернул ошибку или мусор, уверен, что всё в порядке, — на любом входе
// опасность доходит до диспетчера сразу. Помощник может поднять тревогу сам, но не снять (решения владельца 24.12.2026). Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { Resident } from '../../../testing/resident.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { botKit, type BotKit } from './bot-kit.ts';
import type { Kit } from './kit.ts';

let b: BotKit;
let k: Kit;
let ai = '';
beforeAll(async () => {
  if (!url) return;
  ({ k } = b = await botKit('Тест без помощника'));
  ai = (await issueAgentKey(k.t.appPool, k.orgId, 'помощник', 'assistant')).token;
  expect((await k.call('admin', 'PATCH', '/settings', { residentAi: true })).body.residentAi).toBe(true);
  await k.call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ПР', workTypeId: k.ids.wt2 }] });
});
afterAll(async () => k?.close());

const take = async () => (await k.t.api.raw('GET', '/ai/requests?wait=0', undefined, ai)).body.items as { id: string }[];
const answer = async (id: string, body: object) => (await k.t.api.raw('POST', `/ai/requests/${id}/answer`, body, ai)).body;
const label = (more: object = {}) => ({ ok: true, model: 'test', latencyMs: 900, result: { intent: 'no_problem', problem: null, hazard: false, reference: null, confidence: 0.99, ...more } });
const asked = async () => (await k.sql(`select count(*)::int as n from channel.ai_requests where org_id = $1`, [k.orgId])).rows[0].n as number;
/** Помощник снова на связи и не тормозит: прежние запросы ему не в счёт. */
const fresh = () => k.sql(`delete from channel.ai_requests where org_id = $1`, [k.orgId]);
const raised = async (id: string, why: string) => {
  expect(await b.emergencies(), why).toContain('duty:emergency');
  expect((await b.live(id)).filter((s) => s.ended_at === null), why).toHaveLength(1);
};

/** Житель написал непонятное, и вопрос ушёл помощнику. */
async function thinking(): Promise<{ who: Resident; id: string }> {
  await fresh();
  const who = b.someone();
  await who.send({ text: 'у нас беда в ванной' });
  expect(await who.read()).toBe('');
  const [request] = await take();
  return { who, id: request!.id };
}

describe.skipIf(!url)('помощник подвёл, а житель пишет об опасности', () => {
  const FAILS: [string, (id: string) => Promise<unknown>][] = [
    ['молчит', async () => undefined],
    ['вернул ошибку', (id) => answer(id, { ok: false, error: 'timeout' })],
    ['вернул мусор', (id) => answer(id, label({ intent: 'космос', problem: 'нет такого' }))],
    ['уверен, что всё в порядке', (id) => answer(id, label())],
    ['ответил через минуту', async (id) => {
      await k.sql(`update channel.ai_requests set deadline_at = now() - interval '40 seconds' where id = $1`, [id]);
      return answer(id, label());
    }],
  ];

  it('[4-G3] пока он думает над прежними словами: тревога сразу, его поздний ответ ничего не меняет', async () => {
    for (const [what, reply] of FAILS) {
      const { who, id } = await thinking();
      const before = await asked();
      await who.send({ text: 'пахнет газом' });
      const [task] = await who.tasks();
      expect(task, what).toMatchObject({ hazard: 'gas', originalText: 'у нас беда в ванной\nпахнет газом' });
      await raised(task.id, what);
      await reply(id);
      expect(await who.read(), what).toContain(`№${task.number}`);
      expect(await k.task(task.id), what).toMatchObject({ hazard: 'gas', status: 'new' });
      expect((await b.live(task.id))[0], what).toMatchObject({ ended_at: null });
      // Слова об опасности и всё, что после них, помощнику не отправляют.
      await who.text('Выдуманная 15 кв 7');
      expect(await asked(), what).toBe(before);
      await b.over(task.id);
    }
  });

  it('[4-G3] помощник не подключён или тормозит: и обычные слова разбираются по правилам, и опасность — сразу', async () => {
    await fresh();
    await k.sql(`insert into channel.ai_requests (org_id, dialog_id, batch, text, status, created_at, deadline_at)
      select $1, id, 1, 'x', 'waiting', now() - interval '5 minutes', now() - interval '4 minutes' from channel.dialogs where org_id = $1 limit 1`, [k.orgId]);
    const who = b.someone();
    await who.send({ text: 'пахнет гарью в подъезде' });
    const [task] = await who.tasks();
    expect(task).toMatchObject({ hazard: 'fire' });
    await raised(task.id, 'не подключён');
    await b.over(task.id);
  });
});

describe.skipIf(!url)('остальные входы помощника не спрашивают', () => {
  const place = (n: number) => ({ text: `ул. Выдуманная, ${n}`, houseId: n === 15 ? k.ids.h15 : k.ids.h17 });
  const manual = async (description: string) => (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Двери', address: place(17), description })).body.id as string;
  const phone = async (externalId: string, text: string, at: number) => {
    const items = [{ externalId, receivedAt: new Date(Date.now() - 60_000).toISOString(), topicCode: 'ПР', text, address: { text: 'ул. Выдуманная, 15' }, state: 'transferred' }];
    expect((await k.t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: new Date(Date.now() - 50_000 + 1000 * at).toISOString(), items }, b.agent)).status).toBe(200);
    return (await k.sql(`select task_id from integration.calls where org_id = $1 and external_id = $2`, [k.orgId, externalId])).rows[0].task_id as string;
  };
  const toWorker = async (id: string) => {
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    return (await k.call('worker', 'POST', `/tasks/${id}/start`)).body;
  };
  const report = (task: { id: string; title: string; address: object; description: string }, text: string) => k.call('worker', 'POST', `/tasks/${task.id}/reports`, {
    id: randomUUID(), text, photoIds: [], performedAt: new Date(Date.now() - 1000).toISOString(), composedAt: new Date().toISOString(), sentAt: new Date().toISOString(),
    seen: { title: task.title, workTypeId: k.ids.wt2, workTypeTitle: 'Двери', address: task.address, description: task.description },
  });

  it('[4-G3] звонок, исправленная запись, ручная заявка, правка, запись и отчёт работника, дополнение жителя', async () => {
    await fresh();
    const INPUTS: [string, () => Promise<string>][] = [
      ['звонок СТЭК', () => phone('ai1', 'в подъезде пахнет газом', 1)],
      ['исправленная запись звонка', async () => { await phone('ai2', 'капает кран', 2); return phone('ai2', 'капает кран, в подъезде дым', 3); }],
      ['ручная заявка', () => manual('Пахнет газом')],
      ['правка описания', async () => { const id = await manual('Скрипит дверь'); await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Скрипит дверь, пахнет газом' }); return id; }],
      ['запись работника', async () => { const t = await toWorker(await manual('Скрипит дверь')); await k.call('worker', 'POST', `/tasks/${t.id}/notes`, { text: 'В подвале пахнет газом' }); return t.id; }],
      ['отчёт работника', async () => { const t = await toWorker(await manual('Скрипит дверь')); expect((await report(t, 'Дверь смазал. В подвале пахнет газом')).status).toBeLessThan(300); return t.id; }],
      ['дополнение жителя', async () => {
        const who = b.someone();
        await k.call('admin', 'PATCH', '/settings', { residentAi: false });
        await who.text('капает кран, Выдуманная 15 кв 7');
        await who.finish();
        await k.call('admin', 'PATCH', '/settings', { residentAi: true });
        await who.add({ text: 'и ещё в подъезде пахнет газом' });
        return (await who.tasks())[0].id;
      }],
    ];
    for (const [what, make] of INPUTS) {
      const id = await make();
      expect((await k.task(id)).hazard, what).toMatch(/gas|fire/u);
      await raised(id, what);
      await b.over(id);
    }
    expect(await asked()).toBe(0);
  });
});

describe.skipIf(!url)('помощник поднимает тревогу сам', () => {
  it('[4-G4] правила опасности не увидели, он увидел: заявка и сигнал сразу, видно, чья это догадка; снимает только человек', async () => {
    const { who, id } = await thinking();
    expect(await answer(id, label({ intent: 'problem', problem: 'pipe_leak', hazard: true, confidence: 0.8 }))).toEqual({ accepted: true });
    expect(await who.read()).toContain('Похоже, это может быть опасно');
    const [task] = await who.tasks();
    expect(task).toMatchObject({ hazard: 'reported', originalText: 'у нас беда в ванной', address: { houseId: null } });
    expect(task.description).toContain('Тревогу поднял помощник (ИИ)');
    expect(task.description).not.toContain('Житель: есть опасность');
    await raised(task.id, 'ИИ');
    // Следующие слова — той же заявке; помощника о них не спрашивают, и передумать ему негде.
    await who.text('Выдуманная 15 кв 7');
    expect(await k.task(task.id)).toMatchObject({ hazard: 'reported', address: { houseId: k.ids.h15 } });
    expect((await k.end(task.id, 'dismiss')).status).toBe(200);
    expect(await k.task(task.id)).toMatchObject({ hazard: null, status: 'new' });
    await b.over(task.id);
  });
});
