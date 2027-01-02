// Сигнал на телефон. Отправка повторяется, пока не уйдёт или пока сигнал кто-то не примет: сбой Firebase его не теряет.
// В уведомлении только номер и вид работ — без адреса, телефона и текста жителя.
import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { sendApart, type PushLog, type Sender } from '../../push/index.ts';
import type { SignalKind } from '../../settings/index.ts';
import { briefLine, pushBriefs, type PushBrief } from '../../tasks/index.ts';
import { newsRounds } from '../repo/news.ts';
import { claimTodo, putBack, setOutcome, type Todo } from '../repo/recipients.ts';

const HOUR = 3600;
const BATCH = 100;

interface Look {
  /** Вид для приложения: старые сборки знают emergency, escalated и review. */
  type: string;
  channel: string;
  title: string;
  lock: string;
}

const LOOK: Record<SignalKind, Look> = {
  emergency: { type: 'emergency', channel: 'emergency', title: 'Похоже на аварию', lock: 'Возможная авария' },
  overdue: { type: 'escalated', channel: 'escalated', title: 'Заявка просрочена', lock: 'Заявка просрочена' },
  not_taken: { type: 'escalated', channel: 'escalated', title: 'Заявку никто не взял', lock: 'Заявка ждёт' },
  unclassified: { type: 'unclassified', channel: 'escalated', title: 'Нужно разобрать заявку', lock: 'Заявка ждёт разбора' },
  review: { type: 'review', channel: 'review', title: 'Примите работу', lock: 'Ждёт приёмки' },
  not_accepted: { type: 'not_accepted', channel: 'escalated', title: 'Исполнители не приняли заявку', lock: 'Заявка без исполнителя' },
  needs_manual: { type: 'needs_manual', channel: 'escalated', title: 'Назначьте исполнителя', lock: 'Заявка без исполнителя' },
  report_confirm: { type: 'report_confirm', channel: 'returned', title: 'Подтвердите отчёт', lock: 'Отчёт ждёт вас' },
  report_review: { type: 'report_review_late', channel: 'review', title: 'Отчёт ждёт решения', lock: 'Отчёт ждёт решения' },
  transfer_request: { type: 'transfer_request', channel: 'escalated', title: 'Вам передают заявку', lock: 'Передача заявки' },
  transfer_dispute: { type: 'transfer_dispute', channel: 'escalated', title: 'Передачу не приняли', lock: 'Передача заявки' },
  outage_check: { type: 'outage_check', channel: 'escalated', title: 'Уточните отключение', lock: 'Уточните отключение' },
  unparsed: { type: 'unparsed', channel: 'escalated', title: 'Сообщение жителя не разобрано', lock: 'Сообщение ждёт вас' },
};

/** Прежний исполнитель заявку уже не видит: сигнал об отчёте открывает сам отчёт. */
const ABOUT_REPORT: SignalKind[] = ['report_confirm', 'report_review'];

/** Без пометки повторный звонок о том же номере приняли бы за прежний. */
const prefixOf = (t: Todo, news: Set<string>): string => {
  if (t.again && news.has(`${t.signalId}:${t.round}`)) return 'Есть новое: ';
  return t.handover ? 'Передано со смены: ' : '';
};

function dataOf(t: Todo, task: PushBrief | undefined, now: Date, prefix: string): Record<string, string> {
  const look = LOOK[t.kind];
  const many = t.kind === 'emergency' && t.reports > 1 ? ` · обращений: ${t.reports}` : '';
  return {
    type: look.type, channel: look.channel, screen: task ? 'task' : 'home', signalId: t.signalId, signalKind: t.kind,
    title: `${prefix}${look.title}${task ? ` №${task.number}` : ''}`,
    body: `${task ? briefLine(task, 'Откройте, чтобы принять') : 'Откройте, чтобы принять'}${many}`,
    lockText: look.lock, sentAt: now.toISOString(), calledAt: new Date(t.calledAt).toISOString(),
    ...(task ? { taskId: task.id, number: String(task.number) } : {}),
    ...(ABOUT_REPORT.includes(t.kind) ? { screen: 'report', reportId: t.subjectId } : {}),
  };
}

async function deliverOne(pool: pg.Pool, orgId: string, sender: Sender, t: Todo, data: Record<string, string>, log: PushLog, now: Date) {
  const urgent = t.kind === 'emergency';
  const how = { highPriority: urgent || t.kind !== 'review', ttlSeconds: urgent ? HOUR : 12 * HOUR };
  return sendApart(pool, orgId, sender, { personId: t.personId, data, how }, log, async (db, r) => {
    if (r === 'sent' || r === 'no_device') await setOutcome(db, [t.id], r, now);
  });
}

/**
 * Попытка записана отдельной транзакцией раньше самой отправки: её обрыв не отменит счёт попыток. Итог каждой отправки тоже записан сразу:
 * сбой на одной не разошлёт уже ушедшее второй раз. Firebase замолчал — проход кончается, остальные возвращаются в очередь:
 * через две секунды следующий проход начнёт с них, аварии первыми.
 */
export async function deliver(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  const todo = await withOrg(pool, orgId, (db) => claimTodo(db, now, BATCH));
  if (!todo.length) return 0;
  const { tasks, news } = await withOrg(pool, orgId, async (db) => ({
    tasks: await pushBriefs(db, [...new Set(todo.flatMap((t) => t.taskId ?? []))]),
    news: await newsRounds(db, [...new Set(todo.filter((t) => t.kind === 'emergency' && t.again).map((t) => t.signalId))]),
  }));
  let sent = 0;
  for (const [i, t] of todo.entries()) {
    const r = await deliverOne(pool, orgId, sender, t, dataOf(t, t.taskId ? tasks.get(t.taskId) : undefined, now, prefixOf(t, news)), log, now);
    if (r === 'sent') sent++;
    if (r === 'down') {
      await withOrg(pool, orgId, (db) => putBack(db, todo.slice(i + 1).map((x) => x.id), now));
      break;
    }
  }
  return sent;
}
