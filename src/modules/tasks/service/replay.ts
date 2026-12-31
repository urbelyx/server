// Ответ на повтор операции. Сохранённая заявка — без данных жителя: к повтору её могли передать другому.
import type { PoolClient } from 'pg';
import { HttpError } from '../../../http/errors.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { briefOf } from '../repo/brief.ts';
import { getTask, type Task } from '../repo/tasks.ts';
import { canView } from './access.ts';
import { one as handoverNow } from './handover-view.ts';
import { viewOne } from './report-view.ts';

/** Поля заявки с введённым текстом и сведениями о жителе: не запоминаются, на повтор берутся нынешние — тому, кто заявку видит. */
const PRIVATE = [
  'title', 'description', 'address', 'applicantPhone', 'originalText', 'originalTopic', 'resultNote', 'cancelReason', 'returnReason',
  'transferReason', 'fieldWork', 'referral', 'wait', 'partnerWork', 'offerNote',
] as const satisfies readonly (keyof Task)[];

/** Остальное: номера, состояния, времена, названия служб. Запоминается только этот список. */
const PLAIN = [
  'id', 'number', 'version', 'orgId', 'workTypeId', 'workTypeTitle', 'serviceId', 'serviceName', 'servicePhone', 'assigneeId', 'assigneeName', 'status', 'source',
  'photoCount', 'aiCreated', 'reports', 'needsAttention', 'attentionReason', 'quiet', 'residentWaiting', 'escalationLevel', 'escalatedAt', 'startedAt', 'dueAt',
  'receivedAt', 'emergencyGroup', 'externalDueAt', 'externalState', 'externalRoute', 'resolution', 'outage', 'createdAt', 'closedAt', 'handover', 'dispatch',
  'complexity', 'complexityManual', 'hazard', 'emergency', 'emergencyConfirmed', 'triage', 'doneAt', 'review', 'linked',
] as const satisfies readonly (keyof Task)[];

/** Новое поле заявки, о котором не решили, текст в нём или нет, — ошибка сборки, а не утечка. */
type Undecided = Exclude<keyof Task, (typeof PRIVATE)[number] | (typeof PLAIN)[number]>;
const plainOf = (t: Task): [Undecided] extends [never] ? Partial<Task> : never => Object.fromEntries(PLAIN.map((k) => [k, t[k]]));

const isTask = (v: unknown): v is Task => typeof v === 'object' && v !== null && 'applicantPhone' in v && 'assigneeId' in v;
const blank = (): Partial<Task> => ({ ...Object.fromEntries(PRIVATE.map((k) => [k, null])), title: '', address: { text: '' } });

/** Отчёт с телефона: в нём что изменилось в заявке — адрес и текст. */
interface Report { id: string; chainId: string; authorId: string; changes: unknown[] }
const BLANK_REPORT = { changes: [], contentStamp: null, workTypeTitle: null, text: null, fieldResult: null, otherWork: null, opinion: null, decisionNote: null };
const isReport = (v: unknown): v is Report => typeof v === 'object' && v !== null && 'chainId' in v && 'changes' in v;

/** Передача между службами: в ней краткие сведения о заявке — адрес и текст. */
type Transfer = Awaited<ReturnType<typeof handoverNow>>;
const isTransfer = (v: unknown): v is Transfer => typeof v === 'object' && v !== null && 'canSettle' in v && 'task' in v;
const blankTransfer = (h: Transfer): Transfer => ({ ...h, reason: '', answerReason: null, decisionReason: null, task: { ...h.task, title: '', description: null, address: { text: '' } } });

/** Что запомнить: заявку, отчёт и передачу — без закрытых полей, остальное как есть. */
export function forStore(response: unknown): unknown {
  if (isTask(response)) return { ...plainOf(response), ...blank() };
  if (isTransfer(response)) return blankTransfer(response);
  return isReport(response) ? { ...response, ...BLANK_REPORT } : response;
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

/** Передача — какой её сейчас видит одна из двух служб или диспетчер; больше не видит — без адреса и текста. */
async function transferNow(db: PoolClient, me: Principal, stored: Transfer): Promise<Transfer> {
  if ([stored.fromServiceId, stored.toServiceId].some((id) => allowsService(me, 'tasks.view', id))) return handoverNow(db, me, stored.id);
  const brief = await briefOf(db, stored.task.id);
  const h = blankTransfer(stored);
  return { ...h, task: { ...h.task, title: brief?.title ?? 'Заявка', address: { text: brief?.address ?? 'Адрес уточняется' } } };
}

/**
 * Что вернуть на повтор. Действие было выполнено, поэтому это не ошибка: кто видит заявку — получает её с нынешними
 * данными жителя, прежний исполнитель — краткий вид.
 */
export async function forReplay(db: PoolClient, me: Principal, stored: unknown): Promise<unknown> {
  if (isReport(stored)) return reportNow(db, me, stored);
  if (isTransfer(stored)) return transferNow(db, me, stored);
  if (!isTask(stored)) return stored;
  const now = await getTask(db, stored.id);
  if (now && canView(me, now)) return { ...stored, ...Object.fromEntries(PRIVATE.map((k) => [k, now[k]])) };
  const brief = await briefOf(db, stored.id);
  return { ...plainOf(stored), ...blank(), title: brief?.title ?? 'Заявка', address: { text: brief?.address ?? 'Адрес уточняется' } };
}
