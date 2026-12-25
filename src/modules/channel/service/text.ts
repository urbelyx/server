// Текст жителя для правил бота. Само приведение — в модуле hazard: им пользуются и задачи из звонков.
import { normalize } from '../../hazard/index.ts';

export { normalize };

/** Похоже на вопрос: знак вопроса или вопросительное слово в начале. */
export function looksLikeQuestion(raw: string): boolean {
  if (/\?\s*$|\?\s/u.test(raw)) return true;
  return /^(?:а\s+)?(?:когда|почему|зачем|сколько|как|где|куда|кто|какой|какая|какие|какое|что|чем|можно ли|подскажите|скажите|можно)(?![\p{L}])/u.test(
    normalize(raw),
  );
}

/** Текст без вложенных пробелов и с ограничением длины — для описания задачи. */
export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}
