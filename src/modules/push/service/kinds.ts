// Виды уведомлений сотрудникам. Только data: показ строит приложение (свой канал Android, короткая строка на
// заблокированном экране). В уведомлении нет адреса, телефона, имени и текста жителя — только номер и вид работ.
import { briefLine, type PushBrief } from '../../tasks/index.ts';

export type PushKind = 'assigned' | 'unassigned' | 'returned' | 'login_request' | 'device_pending' | 'resident_reply' | 'task_note' | 'offer' | 'offer_closed'
  | 'handover_emergency' | 'handover_moved' | 'handover_kept'
  | 'wait_over' | 'wait_over_away' | 'report_arrived' | 'report_accepted' | 'report_rejected' | 'report_closed';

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
  // Запись по ходу работы: «нет доступа», «нужны материалы». Самого текста в уведомлении нет.
  task_note: { title: 'Новая запись по заявке', lockText: 'Запись по заявке', highPriority: true, ttlSeconds: 24 * HOUR },
  // Предложение исполнителю: первым принял — твоя. Кто не успел, у того уведомление убирает offer_closed (без показа).
  offer: { title: 'Вам предложена заявка', lockText: 'Предложена заявка', highPriority: true, ttlSeconds: HOUR },
  offer_closed: { title: 'Заявку взял другой', lockText: '', highPriority: false, ttlSeconds: HOUR },
  // День возврата отложенной заявки: исполнителю, что к ней пора вернуться.
  wait_over: { title: 'Сегодня вернуться к заявке', lockText: 'Вернуться к заявке', highPriority: true, ttlSeconds: 12 * HOUR },
  // Исполнителя в этот день нет — руководителям службы.
  wait_over_away: { title: 'Пора вернуться, исполнителя нет. Заявка', lockText: 'Заявке нужен исполнитель', highPriority: true, ttlSeconds: 12 * HOUR },
  // Отчёт, пришедший после восстановления сети: заявку успели изменить, передать или закрыть.
  report_arrived: { title: 'Прислан отчёт прежнего исполнителя', lockText: 'Есть отчёт по заявке', highPriority: true, ttlSeconds: 24 * HOUR },
  report_accepted: { title: 'Ваш отчёт принят', lockText: 'Отчёт принят', highPriority: false, ttlSeconds: 24 * HOUR },
  report_rejected: { title: 'Ваш отчёт не приняли', lockText: 'Отчёт не приняли', highPriority: true, ttlSeconds: 24 * HOUR },
  report_closed: { title: 'Заявку закрыли, ехать не нужно', lockText: 'Заявку закрыли', highPriority: true, ttlSeconds: 24 * HOUR },
  login_request: { title: 'Вход в панель', lockText: 'Вход в панель', highPriority: true, ttlSeconds: 120 },
  device_pending: { title: 'Новый телефон ждёт подтверждения', lockText: 'Подтвердите телефон', highPriority: false, ttlSeconds: 24 * HOUR },
};

export function pushData(kind: PushKind, task: PushBrief, sentAt = new Date(), reportId?: string): Record<string, string> {
  const spec = KINDS[kind];
  return {
    type: kind,
    channel: kind,
    // Бывший исполнитель заявку не видит — ему открывается отчёт.
    screen: reportId ? 'report' : kind === 'offer' || kind === 'offer_closed' ? 'offers' : 'task',
    ...(reportId ? { reportId } : {}),
    title: `${spec.title} №${task.number}`,
    body: briefLine(task, 'Заявка'),
    lockText: spec.lockText,
    taskId: task.id,
    number: String(task.number),
    sentAt: sentAt.toISOString(),
  };
}
