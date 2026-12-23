// Виды уведомлений сотрудникам. Только data: показ строит приложение (свой канал Android, короткая строка на
// заблокированном экране). В уведомлении нет адреса, телефона, имени и текста жителя — только номер и вид работ.
import type { PushBrief } from '../../tasks/index.ts';

export type PushKind = 'assigned' | 'unassigned' | 'returned' | 'login_request' | 'device_pending' | 'resident_reply' | 'offer' | 'offer_closed'
  | 'handover_emergency' | 'handover_moved' | 'handover_kept';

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
  handover_emergency: { title: 'Аварийную заявку передают', lockText: 'Аварийную заявку передают', highPriority: true, ttlSeconds: 2 * HOUR },
  handover_moved: { title: 'Заявку передали другой службе', lockText: 'Заявку передали', highPriority: true, ttlSeconds: 24 * HOUR },
  handover_kept: { title: 'Заявка осталась у вашей службы', lockText: 'Заявка осталась у вас', highPriority: false, ttlSeconds: 12 * HOUR },
  // Вид и канал «Ответы жителей» в приложении уже есть.
  resident_reply: { title: 'Житель написал по заявке', lockText: 'Сообщение жителя', highPriority: true, ttlSeconds: 24 * HOUR },
  // Предложение исполнителю: первым принял — твоя. Кто не успел, у того уведомление убирает offer_closed (без показа).
  offer: { title: 'Вам предложена заявка', lockText: 'Предложена заявка', highPriority: true, ttlSeconds: HOUR },
  offer_closed: { title: 'Заявку взял другой', lockText: '', highPriority: false, ttlSeconds: HOUR },
  login_request: { title: 'Вход в панель', lockText: 'Вход в панель', highPriority: true, ttlSeconds: 120 },
  device_pending: { title: 'Новый телефон ждёт подтверждения', lockText: 'Подтвердите телефон', highPriority: false, ttlSeconds: 24 * HOUR },
};

export function pushData(kind: PushKind, task: PushBrief, sentAt = new Date()): Record<string, string> {
  const spec = KINDS[kind];
  return {
    type: kind,
    channel: kind,
    screen: kind === 'offer' || kind === 'offer_closed' ? 'offers' : 'task',
    title: `${spec.title} №${task.number}`,
    body: (task.workTypeTitle ?? 'Заявка').slice(0, 120),
    lockText: spec.lockText,
    taskId: task.id,
    number: String(task.number),
    sentAt: sentAt.toISOString(),
  };
}
