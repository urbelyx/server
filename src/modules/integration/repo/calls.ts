// Связь обращений внешней системы с задачами ядра. Телефон и текст здесь не хранятся — только в задаче.
import type { Queryable } from '../../../db/pool.ts';

export interface CallRow {
  orgId: string;
  connector: string;
  externalId: string;
  receivedAt: string;
  topicCode: string;
  state: string;
  externalStateCode: string | null;
  routedTo: string | null;
  externalDueAt: string | null;
  taskId: string | null;
  noticeId: string | null;
  readAt: string;
}

export async function findCall(
  db: Queryable,
  connector: string,
  externalId: string,
): Promise<{ taskId: string | null; noticeId: string | null; readAt: string } | null> {
  const { rows } = await db.query<{ taskId: string | null; noticeId: string | null; readAt: string }>(
    `select task_id as "taskId", notice_id as "noticeId", read_at as "readAt"
     from integration.calls where connector = $1 and external_id = $2 for update`,
    [connector, externalId],
  );
  return rows[0] ?? null;
}

/** Сохранить обращение; к черновику оповещения может добавиться заявка, прежние связи не меняются. Возвращает true, если его сведения изменились. */
export async function saveCall(db: Queryable, c: CallRow): Promise<boolean> {
  const { rows } = await db.query<{ changed: boolean }>(
    `with old as (select row(topic_code, state, external_state_code, routed_to, external_due_at)::text as d
                  from integration.calls where org_id = $1 and connector = $2 and external_id = $3)
     insert into integration.calls as c (org_id, connector, external_id, received_at, topic_code, state,
       external_state_code, routed_to, external_due_at, task_id, notice_id, read_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $12, $11)
     on conflict (org_id, connector, external_id) do update set received_at = excluded.received_at,
       topic_code = excluded.topic_code, state = excluded.state, external_state_code = excluded.external_state_code,
       routed_to = excluded.routed_to, external_due_at = excluded.external_due_at, read_at = excluded.read_at,
       task_id = coalesce(c.task_id, excluded.task_id), notice_id = coalesce(c.notice_id, excluded.notice_id), updated_at = now()
     returning (select d from old) is distinct from row(topic_code, state, external_state_code, routed_to, external_due_at)::text as changed`,
    [c.orgId, c.connector, c.externalId, c.receivedAt, c.topicCode, c.state, c.externalStateCode, c.routedTo,
      c.externalDueAt, c.taskId, c.readAt, c.noticeId],
  );
  return rows[0]!.changed;
}

/**
 * Приём звонков и переразбор задач организации идут по очереди, не одновременно. Оба занимают строки задач
 * и дома в своём порядке; вместе они могли бы встать во взаимную блокировку, и база прервала бы одного из них.
 * Переразбор редкий, пачка звонков — около секунды, так что ожидание короткое.
 */
export async function lockDispatch(db: Queryable, orgId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('dispatch:' || $1, 0))`, [orgId]);
}
