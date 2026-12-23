// Виды уведомлений сотрудникам. Только data: показ строит приложение (свой канал Android, короткая строка на
// заблокированном экране). В уведомлении нет адреса, телефона, имени и текста жителя — только номер и вид работ.
import type { PushBrief } from '../../tasks/index.ts';

export type PushKind = 'assigned' | 'unassigned' | 'returned' | 'review' | 'escalated' | 'emergency' | 'login_request' | 'device_pending' | 'resident_reply'
  | 'handover_request' | 'handover_dispute' | 'handover_moved' | 'handover_kept';

interface Spec {
  title: string;
  lockText: string;
  highPriority: boolean;
  ttlSeconds: number;
}

const HOUR = 3600;
export const KINDS: Record<PushKind, Spec> = {
  assigned: { title: 'Новая заявка', lockText: 'Новая заявка', highPriority: true, ttlSeconds: 24 * HOUR },
  unassigned: { title: 'Заявка без исполнителя', lockText: 'Заявка без исполнителя', highPriority: false, ttlSeconds: 12 * HOUR },
  returned: { title: 'Заявку вернули на доработку', lockText: 'Заявку вернули', highPriority: true, ttlSeconds: 24 * HOUR },
  review: { title: 'Заявка выполнена — проверьте', lockText: 'Ждёт проверки', highPriority: false, ttlSeconds: 24 * HOUR },
  escalated: { title: 'Заявку никто не взял', lockText: 'Заявка ждёт', highPriority: true, ttlSeconds: 12 * HOUR },
  emergency: { title: 'Похоже на аварию', lockText: 'Возможная авария', highPriority: true, ttlSeconds: 2 * HOUR },
  handover_request: { title: 'Просят принять заявку', lockText: 'Просят принять заявку', highPriority: true, ttlSeconds: 2 * HOUR },
  handover_dispute: { title: 'Решите, чья заявка', lockText: 'Спор между службами', highPriority: true, ttlSeconds: 12 * HOUR },
  handover_moved: { title: 'Заявку передали другой службе', lockText: 'Заявку передали', highPriority: true, ttlSeconds: 24 * HOUR },
  handover_kept: { title: 'Заявка осталась у вашей службы', lockText: 'Заявка осталась у вас', highPriority: false, ttlSeconds: 12 * HOUR },
  // Вид и канал «Ответы жителей» в приложении уже есть.
  resident_reply: { title: 'Житель написал по заявке', lockText: 'Сообщение жителя', highPriority: true, ttlSeconds: 24 * HOUR },
  login_request: { title: 'Вход в панель', lockText: 'Вход в панель', highPriority: true, ttlSeconds: 120 },
  device_pending: { title: 'Новый телефон ждёт подтверждения', lockText: 'Подтвердите телефон', highPriority: false, ttlSeconds: 24 * HOUR },
};

/** Подъём: уровень 2 — срок прошёл, 3 — долгая просрочка; уровень 1 — не взяли вовремя. */
function escalatedTitle(level: number): string {
  return level >= 2 ? 'Заявка просрочена' : KINDS.escalated.title;
}

export function pushData(kind: PushKind, task: PushBrief, level = 0, sentAt = new Date()): Record<string, string> {
  const spec = KINDS[kind];
  const head = kind === 'escalated' ? escalatedTitle(level) : spec.title;
  return {
    type: kind,
    channel: kind,
    screen: 'task',
    title: `${head} №${task.number}`,
    body: (task.workTypeTitle ?? 'Заявка').slice(0, 120),
    lockText: spec.lockText,
    taskId: task.id,
    number: String(task.number),
    sentAt: sentAt.toISOString(),
  };
}
