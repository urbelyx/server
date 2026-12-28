// Кому можно поручить работу: активный сотрудник службы, чья роль даёт право выполнять (tasks.complete).
// Начальник без этого права не сможет ни начать, ни закончить заявку — исполнителем его не ставим.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import { staffOfService } from '../../people/index.ts';
import { hasPermission } from '../../rights/index.ts';

const performs = (p: { roles: string[] }) => hasPermission(p.roles, 'tasks.complete');

/** Исполнители службы. */
export async function performersOf(db: PoolClient, serviceId: string): Promise<Set<string>> {
  return new Set((await staffOfService(db, serviceId)).filter(performs).map((p) => p.id));
}

export async function ensurePerformer(db: PoolClient, serviceId: string, personId: string): Promise<void> {
  const person = (await staffOfService(db, serviceId)).find((p) => p.id === personId);
  if (!person) throw conflict('Исполнитель не состоит в службе задачи или неактивен', 'not_in_service');
  if (!performs(person)) {
    throw conflict('Этот сотрудник не выполняет заявки. Назначьте работника или мастера', 'not_performer');
  }
}
