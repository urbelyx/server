// Ожидание словами: коротко сотруднику в уведомление и жителю в «Мои заявки».
import type { WaitReason } from '../repo/waits.ts';
import type { PushBrief } from './push-brief.ts';

const STAFF: Record<WaitReason, string> = {
  resident: 'ждёт жителя', material: 'ждёт материал', other_service: 'ждёт другую службу', contractor: 'ждёт подрядчика',
  shutdown: 'ждёт отключения или погоды', decision: 'ждёт решения', no_time: 'отложена',
};

/** Состояние без внутренней даты (владелец, U77): день возврата жителю ничего не обещает. */
const RESIDENT: Record<WaitReason, string> = {
  resident: 'ждём, когда вам будет удобно принять мастера', material: 'ждём материалы', other_service: 'ждём другую службу',
  contractor: 'ждём подрядную организацию', shutdown: 'ждём, когда можно будет провести работы', decision: 'ждём решения о работах', no_time: 'работа отложена',
};

export const residentWaitWords = (reason: WaitReason | null): string | null => (reason ? RESIDENT[reason] : null);

/** Строка уведомления: вид работ и чего ждёт заявка, «Замена крана · ждёт материал до 30.12». Без слов человека: в них бывает личное. */
export function briefLine(t: Pick<PushBrief, 'workTypeTitle' | 'wait'>, fallback: string): string {
  const title = (t.workTypeTitle ?? fallback).slice(0, 120);
  if (!t.wait) return title;
  const [, month, day] = t.wait.until.split('-');
  return `${title} · ${STAFF[t.wait.reason]} до ${day}.${month}`;
}
