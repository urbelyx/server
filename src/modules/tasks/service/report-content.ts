// Что работник видел в заявке и что в ней сейчас. Чистые функции, без базы.
import { fingerprint } from './fingerprint.ts';
import type { Task } from '../repo/tasks.ts';

export interface Seen {
  title: string;
  workTypeId?: string | null;
  workTypeTitle?: string | null;
  address: { text: string; premise?: string | null; entrance?: string | null };
  description?: string | null;
}

export type ChangeField = 'address' | 'premise' | 'entrance' | 'work_type' | 'title' | 'description';
export interface Change {
  field: ChangeField;
  from: string | null;
  to: string | null;
}

type Content = Pick<Task, 'title' | 'workTypeId' | 'workTypeTitle' | 'address' | 'description'>;

/** Лишние пробелы и пустая строка вместо «нет значения» — не изменение. */
const clean = (v: string | null | undefined): string | null => v?.replace(/\s+/g, ' ').trim() || null;

/**
 * Важное, что изменилось, пока работник был без сети: адрес, квартира, подъезд, вид работ, содержание задания.
 * Срок, приоритет и комментарии сюда не входят (решение владельца 23.12.2026).
 */
export function changesSince(seen: Seen | null, now: Content): Change[] {
  if (!seen) return [];
  const list: Change[] = [];
  const add = (field: ChangeField, from: string | null | undefined, to: string | null | undefined) => {
    if (clean(from) !== clean(to)) list.push({ field, from: clean(from), to: clean(to) });
  };
  add('address', seen.address.text, now.address.text);
  add('premise', seen.address.premise, now.address.premise);
  add('entrance', seen.address.entrance, now.address.entrance);
  const typeKnown = seen.workTypeId !== undefined;
  const typeChanged = typeKnown && (seen.workTypeId ?? null) !== now.workTypeId;
  if (typeChanged) list.push({ field: 'work_type', from: clean(seen.workTypeTitle), to: clean(now.workTypeTitle) });
  // Заголовок следует за видом работ: одно изменение не показывается дважды.
  else add('title', seen.title, now.title);
  add('description', seen.description, now.description);
  return list;
}

/** Метка нынешнего содержания: работник подтверждает именно то, что увидел на экране. */
export const contentStamp = (t: Content): string => fingerprint({
  title: clean(t.title), workTypeId: t.workTypeId, address: clean(t.address.text), premise: clean(t.address.premise),
  entrance: clean(t.address.entrance), description: clean(t.description),
}).slice(0, 32);
