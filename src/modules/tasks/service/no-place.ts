// Заявка об опасности, адрес которой житель ещё не назвал (тревога сразу, решение владельца 24.12.2026). Она у диспетчера:
// по адресам, известным из прежних заявок, никого сами не отправляем — там ли это, неизвестно.
import type { TaskAddress } from '../repo/tasks.ts';

/** Вместо адреса в заявке. */
export const NO_PLACE = 'Адрес не подтверждён';
export const noPlace = (a: TaskAddress): boolean => !a.houseId && a.text === NO_PLACE;

const NOT_NAMED = 'Адрес происшествия житель ещё не назвал.';
const KNOWN = 'Известные адреса жителя (не подтверждены): ';
const MAYBE = 'Возможные дома по словам жителя: ';

/** Что известно, пока адреса нет. Строки описания: с адресом они исчезают, кто бы его ни указал. */
export function placeLines(known: string[], maybe: string[]): string[] {
  return [NOT_NAMED, ...(maybe.length ? [`${MAYBE}${maybe.join('; ')}.`] : []), ...(known.length ? [`${KNOWN}${known.join('; ')}.`] : [])];
}

const isPlaceLine = (line: string) => line === NOT_NAMED || line.startsWith(KNOWN) || line.startsWith(MAYBE);

export const withoutPlaceLines = (text: string | null): string | null =>
  text?.split('\n').filter((l) => !isPlaceLine(l)).join('\n').trim() || null;

/** Житель назвал улицу, под которую подходит несколько домов. */
export function withMaybe(text: string | null, houses: string[]): string {
  const rest = (text ?? '').split('\n').filter((l) => !l.startsWith(MAYBE));
  const at = rest.indexOf(NOT_NAMED);
  const line = `${MAYBE}${houses.join('; ')}.`;
  return (at < 0 ? [...rest, line] : [...rest.slice(0, at + 1), line, ...rest.slice(at + 1)]).join('\n').trim();
}
