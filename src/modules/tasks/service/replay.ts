// Ответ на повтор операции. Сохранённая заявка — без данных жителя: к повтору её могли передать другому.
import type { PoolClient } from 'pg';
import { HttpError } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { briefOf } from '../repo/brief.ts';
import { getTask, type Task } from '../repo/tasks.ts';
import { canView } from './access.ts';
import { viewOne } from './report-view.ts';

/** Поля заявки с введённым текстом и сведениями о жителе. */
const PRIVATE = [
  'title', 'description', 'address', 'applicantPhone', 'originalText', 'originalTopic', 'resultNote', 'cancelReason', 'returnReason',
  'transferReason', 'fieldWork', 'referral',
] as const satisfies readonly (keyof Task)[];

const isTask = (v: unknown): v is Task => typeof v === 'object' && v !== null && 'applicantPhone' in v && 'assigneeId' in v;
const blank = (): Partial<Task> => ({ ...Object.fromEntries(PRIVATE.map((k) => [k, null])), title: '', address: { text: '' } });

/** Отчёт с телефона: в нём что изменилось в заявке — адрес и текст. */
interface Report { id: string; chainId: string; changes: unknown[] }
const isReport = (v: unknown): v is Report => typeof v === 'object' && v !== null && 'chainId' in v && 'changes' in v;

/** Что запомнить: заявку и отчёт — без закрытых полей, остальное как есть. */
export function forStore(response: unknown): unknown {
  if (isTask(response)) return { ...response, ...blank() };
  return isReport(response) ? { ...response, changes: [], contentStamp: null, workTypeTitle: null } : response;
}

/** Отчёт — каким его автор или ответственный видит сейчас; больше не видит — сохранённый, без данных заявки. */
async function reportNow(db: PoolClient, me: Principal, stored: Report): Promise<unknown> {
  try {
    return await viewOne(db, me, stored.id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return forStore(stored);
    throw e;
  }
}

/**
 * Что вернуть на повтор. Действие было выполнено, поэтому это не ошибка: кто видит заявку — получает её с нынешними
 * данными жителя, прежний исполнитель — краткий вид.
 */
export async function forReplay(db: PoolClient, me: Principal, stored: unknown): Promise<unknown> {
  if (isReport(stored)) return reportNow(db, me, stored);
  if (!isTask(stored)) return stored;
  const now = await getTask(db, stored.id);
  if (now && canView(me, now)) return { ...stored, ...Object.fromEntries(PRIVATE.map((k) => [k, now[k]])) };
  const brief = await briefOf(db, stored.id);
  return { ...stored, ...blank(), title: brief?.title ?? 'Заявка', address: { text: brief?.address ?? 'Адрес уточняется' } };
}
