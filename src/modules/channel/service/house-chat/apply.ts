// Записать разобранную пачку: темы чата, задачи «Создано ИИ», число жителей по уже созданной задаче. Чат заблокирован вызывающим.
import type { PoolClient } from 'pg';
import { canonicalHouseId, houseBrief, streetsInText } from '../../../houses/index.ts';
import { getOrgSettings, type OrgSettings } from '../../../settings/index.ts';
import { dangerInChat, moreReports, taskBriefs, taskFromMessenger } from '../../../tasks/index.ts';
import { afterSuccess, deleteMessages, type QueuedMessage } from '../../repo/house-chat-queue.ts';
import type { HouseChatRow } from '../../repo/house-chats.ts';
import { linkTask, saveTopic, setStatus, tasksToday, topicsWithTask } from '../../repo/house-chat-topics.ts';
import { workTypeOf } from '../ports.ts';
import { kindTitle } from '../problem.ts';
import { decide, fold, reportersWithin, type BatchResult, type TopicState } from './fold.ts';
import { ZONES } from './labels.ts';
import { prepareSummary } from './text.ts';

const TIME_ZONE = process.env.ORG_TIME_ZONE ?? 'Asia/Yekaterinburg';
const when = (ms: number) => new Intl.DateTimeFormat('ru-RU', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(ms);

/** Описание задачи: суть и число жителей — без имён, цитат и телефонов. */
export function describe(t: TopicState, chatTitle: string | null, reporters: number, byRules: boolean): string {
  const lines = [
    `Создано ИИ по домовому чату${chatTitle ? ` «${chatTitle.slice(0, 120)}»` : ''}.`,
    `Суть: ${t.summary}.`,
    `Сообщили жителей: ${reporters}, первое сообщение — ${when(t.firstAt)}.`,
  ];
  if (t.hazard) lines.push('Возможна опасность — проверить в первую очередь.');
  if (t.zone !== 'ours' && t.zone !== 'unclear' && ZONES[t.zone]) lines.push(`Возможно, это не наша работа: ${ZONES[t.zone]}. Проверить.`);
  if (byRules) lines.push('ИИ не ответил — проблему определили обычные правила. Проверить.');
  lines.push('Заявителя и телефона нет: уточнить можно в чате дома.');
  return lines.join('\n');
}

async function createTask(db: PoolClient, orgId: string, actorId: string | null, chat: HouseChatRow, t: TopicState & { id: string }, cfg: OrgSettings, byRules: boolean) {
  const houseId = await canonicalHouseId(db, chat.houseId!);
  const house = await houseBrief(db, houseId);
  const now = Date.now();
  const taskId = await taskFromMessenger(db, orgId, actorId, {
    sourceId: `${chat.channel}:house-chat:${t.id}`, receivedAt: new Date(now).toISOString(),
    workTypeId: t.problem ? await workTypeOf(db, t.problem, t.summary) : null,
    fallbackTitle: t.problem ? kindTitle(t.problem) : `Домовой чат: ${t.summary}`,
    text: describe(t, chat.title, reportersWithin(t, cfg.houseChatWindowMinutes, now), byRules),
    address: { houseId, text: house!.addressText, premise: null }, applicantPhone: null,
    hazard: t.hazard ? 'reported' : null, aiCreated: true, reports: Math.max(1, reportersWithin(t, cfg.emergencyWindowMinutes, now)),
  });
  await linkTask(db, t.id, taskId);
}

/** Задача закрыта — тема закончена; отменена — сутки молчим о ней (диспетчер решил, что задачи не нужно). */
export async function followTasks(db: PoolClient, chatId: string | null): Promise<void> {
  const topics = await topicsWithTask(db, chatId);
  const status = new Map((await taskBriefs(db, topics.map((t) => t.taskId))).map((b) => [b.id, b.status]));
  const having = (s: string) => topics.filter((t) => status.get(t.taskId) === s).map((t) => t.id);
  await setStatus(db, having('closed'), 'closed');
  await setStatus(db, having('cancelled'), 'muted');
}

async function safeSummary(db: PoolClient, t: TopicState): Promise<string> {
  const text = t.summary ? prepareSummary(t.summary, await streetsInText(db, t.summary)) : null;
  return (text ?? (t.problem ? kindTitle(t.problem) : 'Жители пишут о проблеме')).replace(/[.\s]+$/u, '');
}

export async function applyResult(
  db: PoolClient, orgId: string, actorId: string | null, chat: HouseChatRow, known: Map<string, TopicState>, messages: QueuedMessage[],
  result: BatchResult, byRules = false,
): Promise<void> {
  const cfg = await getOrgSettings(db);
  const now = Date.now();
  const wasDangerous = new Set([...known.values()].filter((t) => t.hazard).map((t) => t.id));
  const changed = fold(known, messages.map((m, i) => ({ n: i + 1, key: m.authorKey, at: m.sentAt.getTime() })), result, now);
  let today = await tasksToday(db, chat.id, TIME_ZONE);
  // Опасное — первым: обычные проблемы не должны занять его место в суточном пределе.
  for (const t of changed.sort((a, b) => Number(b.hazard) - Number(a.hazard))) {
    t.summary = await safeSummary(db, t);
    const verdict = t.status === 'open' ? decide(t, cfg, today, now) : null;
    t.reason = verdict === 'create' ? null : verdict;
    const id = await saveTopic(db, orgId, chat.id, t);
    if (verdict === 'create') {
      await createTask(db, orgId, actorId, chat, { ...t, id }, cfg, byRules);
      today += 1;
    } else if (t.status === 'task' && t.taskId) {
      const words = (t.said ?? []).map((n) => messages[n - 1]!.text).join('. ');
      // Опасность, которую отметил только помощник, сообщается один раз: иначе каждая пачка поднимала бы людей заново.
      await dangerInChat(db, { orgId, actorId }, t.taskId, { said: words, reported: t.hazard && !wasDangerous.has(t.id), about: t.summary });
      await moreReports(db, orgId, { id: t.taskId, houseId: await canonicalHouseId(db, chat.houseId!) }, Math.max(1, reportersWithin(t, cfg.emergencyWindowMinutes, now)));
    }
  }
  await deleteMessages(db, messages.map((m) => m.id));
  await afterSuccess(db, chat.id);
}
