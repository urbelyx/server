// Сообщение прочитал человек и закрыл без заявки: житель узнаёт причину и что делать дальше (решение владельца 25.12.2026, правило 5).
import { conflict } from '../../../http/errors.ts';
import { B, reply } from './replies.ts';
import { clip } from './text.ts';
import type { Reply } from './types.ts';

export type CloseReason = 'answered' | 'by_phone' | 'already_registered' | 'clarify' | 'no_work';
export interface CloseInput {
  taskId?: string | null;
  reason?: CloseReason;
  text?: string;
}

const NEXT = 'Если вопрос остался или что-то сломалось, напишите сюда.';

/** Номер чужой заявки жителю не называем: «уже есть» — и всё. */
const WORDS: Record<CloseReason, (about: string, text: string) => string> = {
  answered: (about, text) => `Ответ диспетчера на ваше сообщение${about}:\n${text}\n\n${NEXT}`,
  by_phone: (about) => `Ваше сообщение${about} закрыто без заявки: вопрос решён по телефону. ${NEXT}`,
  already_registered: (about) => `Ваше сообщение${about} прочитал диспетчер. Об этой неисправности уже есть заявка, вторая не нужна. Если станет хуже или появится опасность, напишите сюда.`,
  clarify: (about, text) => `Диспетчер прочитал ваше сообщение${about} и просит уточнить:\n${text}\n\nОтветьте здесь одним сообщением, он его прочитает.`,
  no_work: (about, text) => `Ваше сообщение${about} закрыто без заявки. ${text || 'Неисправности, по которой нужен мастер, диспетчер в нём не нашёл.'} ${NEXT}`,
};
const NEEDS_TEXT = new Set<CloseReason>(['answered', 'clarify']);

/** Что ответить жителю. Причины нет, а житель что-то написал, — закрыть молча нельзя. */
export function closeAnswer(c: CloseInput, said: string | null, waits: boolean): Reply | null {
  if (c.taskId || !waits) return null;
  if (!c.reason) throw conflict('Выберите, что ответить жителю', 'reason_needed');
  const text = c.text?.trim() ?? '';
  if (!text && NEEDS_TEXT.has(c.reason)) throw conflict(c.reason === 'clarify' ? 'Напишите, что уточнить' : 'Напишите ответ жителю', 'text_needed');
  const about = said ? ` «${clip(said, 80)}»` : '';
  return reply(WORDS[c.reason](about, text), ...(c.reason === 'clarify' ? [] : [[B.newRequest]]), [B.menu]);
}
