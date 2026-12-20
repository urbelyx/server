// Задачу передали другому: тому, кто её раньше вёл, — понятный ответ вместо «не найдено».
import type { PoolClient } from 'pg';
import { HttpError, notFound } from '../../../http/errors.ts';
import { entriesFor, type JournalRow } from '../../journal/index.ts';
import { namesOf } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { titlesOf } from '../../services/index.ts';
import type { Task } from '../repo/tasks.ts';

const MOVES = ['tasks.assign', 'tasks.take', 'tasks.transfer', 'tasks.classify'];
const str = (v: unknown) => (typeof v === 'string' ? v : null);

/** Вёл ли сотрудник задачу раньше: был исполнителем или задачу передали из его службы. */
function wasMine(me: Principal, rows: JournalRow[]): boolean {
  const services = new Set(me.memberships.map((m) => m.serviceId));
  return rows.some((r) => r.details.assigneeId === me.userId || (r.action === 'tasks.transfer' && services.has(str(r.details.fromServiceId) ?? '')));
}

/**
 * Ошибка для задачи, которую сотрудник не видит. Если он её раньше вёл — 404 task_transferred
 * «Заявку № N передали: кому (решил кто)», только имена сотрудников и служб. Иначе — обычное «не найдено».
 */
export async function notVisible(db: PoolClient, me: Principal, task: Task | null): Promise<HttpError> {
  if (!task) return notFound();
  const rows = await entriesFor(db, 'task', task.id);
  if (!wasMine(me, rows)) return notFound();
  const last = [...rows].reverse().find((r) => MOVES.includes(r.action));
  const person = task.assigneeId && task.assigneeId !== me.userId ? task.assigneeId : null;
  const people = await namesOf(db, [person, last?.actorId].filter((v): v is string => !!v));
  const to = (person && people.get(person)) ?? (await titlesOf(db, [task.serviceId])).get(task.serviceId) ?? 'другой службе';
  const by = last?.actorId ? people.get(last.actorId) : null;
  return new HttpError(404, 'task_transferred', `Заявку № ${task.number} передали: ${to}${by ? ` (решил ${by})` : ''}`);
}
