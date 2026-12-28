// Ожидание заявки (core.task_waits): действующее у заявки одно, законченные остаются историей.
import type { Queryable } from '../../../db/pool.ts';

export const WAIT_REASONS = ['resident', 'material', 'other_service', 'contractor', 'shutdown', 'decision', 'no_time'] as const;
export type WaitReason = (typeof WAIT_REASONS)[number];
export type WaitEnd = 'done' | 'returned' | 'cancelled' | 'expired' | 'extended' | 'moved' | 'danger';

export interface TaskWait {
  reason: WaitReason;
  /** День возврата, ГГГГ-ММ-ДД по времени организации. */
  until: string;
  note: string | null;
  /** С какого времени ждёт без перерыва: продление его не меняет. */
  since: string;
  by: { id: string; name: string };
}

/** Действующее ожидание заявки из core.tasks — полем в списке её полей. */
export const WAIT_JSON = `(select json_build_object('reason', w.reason, 'until', to_char(w.until, 'YYYY-MM-DD'), 'note', w.note,
     'since', (select min(x.set_at) from core.task_waits x where x.task_id = w.task_id
       and x.set_at >= coalesce((select max(e.ended_at) from core.task_waits e where e.task_id = w.task_id and e.end_reason <> 'extended'), '-infinity')),
     'by', json_build_object('id', w.set_by, 'name', (select p.name from core.people p where p.id = w.set_by)))
   from core.task_waits w where w.task_id = core.tasks.id and w.ended_at is null)`;

/** Заявка id ждёт. Отбором по короткому списку, а не подзапросом на каждую строку: заявок тысячи, ждущих десятки. */
export const IS_WAITING = (id: string) => `${id} in (select w.task_id from core.task_waits w where w.ended_at is null)`;

/** «Пришёл день, а исполнителя нет» — только этой причиной ожидание и помечает заявку. */
const OVER = 'wait_over';

export async function insertWait(
  db: Queryable, w: { orgId: string; taskId: string; reason: WaitReason; until: string; note: string | null; by: string },
): Promise<void> {
  await db.query(
    `insert into core.task_waits (org_id, task_id, reason, until, note, set_by) values ($1, $2, $3, $4, $5, $6)`,
    [w.orgId, w.taskId, w.reason, w.until, w.note, w.by]);
}

/** Закончить действующее ожидание. false — его уже нет: второй раз не кончаем. */
export async function endWait(db: Queryable, taskId: string, how: WaitEnd, by: string | null): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.task_waits set ended_at = now(), end_reason = $2, ended_by = $3 where task_id = $1 and ended_at is null returning id`, [taskId, how, by]);
  return (rowCount ?? 0) > 0;
}

/** Карточку с прежним ожиданием больше не принимать: триггер версии на ожидание не смотрит. */
export async function bumpVersion(db: Queryable, taskId: string): Promise<void> {
  await db.query('update core.tasks set version = version + 1, updated_at = now() where id = $1', [taskId]);
}

/** Пришёл день, а исполнителя нет: заявке нужен человек. Другую причину, если она уже есть, не затираем. */
export async function markWaitOver(db: Queryable, taskId: string): Promise<void> {
  await db.query(
    `update core.tasks set needs_attention = true, attention_reason = '${OVER}', updated_at = now() where id = $1 and not needs_attention`, [taskId]);
}

/** Заявкой снова занялись — пометка больше не нужна. */
export async function clearWaitOver(db: Queryable, taskId: string): Promise<void> {
  await db.query(
    `update core.tasks set needs_attention = false, attention_reason = null where id = $1 and attention_reason = '${OVER}'`, [taskId]);
}

/** Какие из заявок ждут сейчас. */
export async function waitingAmong(db: Queryable, taskIds: string[]): Promise<string[]> {
  if (!taskIds.length) return [];
  const { rows } = await db.query<{ id: string }>(
    `select task_id as id from core.task_waits where task_id = any($1::uuid[]) and ended_at is null order by task_id`, [taskIds]);
  return rows.map((r) => r.id);
}

/** Занять заявку, если её сейчас никто не меняет. Занята — вернёмся через минуту. */
export async function tryLockTask(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query('select 1 from core.tasks where id = $1 for no key update skip locked', [id]);
  return (rowCount ?? 0) > 0;
}
