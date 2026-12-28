// Повтор запроса с тем же ключом: о словах из него людей уже звали, когда первый отказ их сохранил (refused-words.ts).
// Само действие со второго раза может пройти, но его слова — не новое сообщение: опасность за это время могли снять.
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage<string>();

/** Выполнить действие, слова которого уже услышаны. */
export const withHeard = <T>(words: string, fn: () => T): T => storage.run(words.trim(), fn);

/** Эти слова — повтор уже услышанных. */
export function wasHeard(text: string | null | undefined): boolean {
  const heard = storage.getStore();
  return heard !== undefined && text?.trim() === heard;
}
