// Сигнал на телефон. Отправка повторяется, пока не уйдёт или пока сигнал кто-то не примет: сбой Firebase его не теряет.
// В уведомлении только номер и вид работ — без адреса, телефона и текста жителя.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { sendToPerson, type PushLog, type Sender } from '../../push/index.ts';
import type { SignalKind } from '../../settings/index.ts';
import { pushBriefs, type PushBrief } from '../../tasks/index.ts';
import { claimTodo, setOutcome, type Todo } from '../repo/recipients.ts';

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
};

/** Прежний исполнитель заявку уже не видит: сигнал об отчёте открывает сам отчёт. */
const ABOUT_REPORT: SignalKind[] = ['report_confirm', 'report_review'];

function dataOf(t: Todo, task: PushBrief | undefined, now: Date): Record<string, string> {
  const look = LOOK[t.kind];
  const again = t.handover ? 'Передано со смены: ' : '';
  const many = t.kind === 'emergency' && t.reports > 1 ? ` · обращений: ${t.reports}` : '';
  return {
    type: look.type, channel: look.channel, screen: task ? 'task' : 'home', signalId: t.signalId, signalKind: t.kind,
    title: `${again}${look.title}${task ? ` №${task.number}` : ''}`,
    body: `${(task?.workTypeTitle ?? 'Откройте, чтобы принять').slice(0, 120)}${many}`,
    lockText: look.lock, sentAt: now.toISOString(),
    ...(task ? { taskId: task.id, number: String(task.number) } : {}),
    ...(ABOUT_REPORT.includes(t.kind) ? { screen: 'report', reportId: t.subjectId } : {}),
  };
}

async function deliverOne(db: PoolClient, sender: Sender, t: Todo, task: PushBrief | undefined, log: PushLog, now: Date): Promise<boolean> {
  const urgent = t.kind === 'emergency';
  const how = { highPriority: urgent || t.kind !== 'review', ttlSeconds: urgent ? HOUR : 12 * HOUR };
  const result = await sendToPerson(db, sender, t.personId, dataOf(t, task, now), how, log);
  if (result !== 'failed') await setOutcome(db, [t.id], result, now);
  return result === 'sent';
}

/** Попытка записана отдельной транзакцией раньше самой отправки: её обрыв не отменит счёт попыток. */
export async function deliver(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  const todo = await withOrg(pool, orgId, (db) => claimTodo(db, now, BATCH));
  if (!todo.length) return 0;
  return withOrg(pool, orgId, async (db) => {
    const tasks = await pushBriefs(db, [...new Set(todo.flatMap((t) => t.taskId ?? []))]);
    let sent = 0;
    for (const t of todo) if (await deliverOne(db, sender, t, t.taskId ? tasks.get(t.taskId) : undefined, log, now)) sent++;
    return sent;
  });
}
