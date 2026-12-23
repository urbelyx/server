// Ответ на повтор операции. Сохранённая заявка — без данных жителя: к повтору её могли передать другому.
import type { PoolClient } from 'pg';
import type { Principal } from '../../rights/index.ts';
import { briefOf } from '../repo/brief.ts';
import { getTask, type Task } from '../repo/tasks.ts';
import { canView } from './access.ts';

/** Поля заявки с введённым текстом и сведениями о жителе. */
const PRIVATE = [
  'title', 'description', 'address', 'applicantPhone', 'originalText', 'originalTopic', 'resultNote', 'cancelReason', 'returnReason',
  'transferReason', 'fieldWork',
] as const satisfies readonly (keyof Task)[];

const isTask = (v: unknown): v is Task => typeof v === 'object' && v !== null && 'applicantPhone' in v && 'assigneeId' in v;
const blank = (): Partial<Task> => ({ ...Object.fromEntries(PRIVATE.map((k) => [k, null])), title: '', address: { text: '' } });

/** Что запомнить: заявку — без закрытых полей, остальное как есть. */
export const forStore = (response: unknown): unknown => (isTask(response) ? { ...response, ...blank() } : response);

/**
 * Что вернуть на повтор. Действие было выполнено, поэтому это не ошибка: кто видит заявку — получает её с нынешними
 * данными жителя, прежний исполнитель — краткий вид.
 */
export async function forReplay(db: PoolClient, me: Principal, stored: unknown): Promise<unknown> {
  if (!isTask(stored)) return stored;
  const now = await getTask(db, stored.id);
  if (now && canView(me, now)) return { ...stored, ...Object.fromEntries(PRIVATE.map((k) => [k, now[k]])) };
  const brief = await briefOf(db, stored.id);
  return { ...stored, ...blank(), title: brief?.title ?? 'Заявка', address: { text: brief?.address ?? 'Адрес уточняется' } };
}
