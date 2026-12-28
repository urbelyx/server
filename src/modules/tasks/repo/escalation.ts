import type { Queryable } from '../../../db/pool.ts';
import { EMERGENCY } from '../../hazard/index.ts';
import { onHold } from '../../signals/index.ts';
import type { EscalationSettings, TaskStatus } from '../service/rules.ts';

export interface OpenTask extends EscalationSettings {
  id: string;
  status: TaskStatus;
  createdAt: string;
  dueAt: string;
  level: number;
  emergency: boolean;
}

/**
 * Открытые задачи организации с настройками их службы, порциями по номеру записи (after — последняя прошлой порции).
 * Занятые другой проверкой или действием пропускаются до следующего запуска.
 * Отложенную заявку «не взяли» не поднимает ровно столько же, сколько молчит её сигнал; просрочка — как у всех.
 */
export async function lockOpenTasks(db: Queryable, limit: number, after: string | null, now: Date): Promise<OpenTask[]> {
  const { rows } = await db.query<OpenTask>(
    `select t.id, t.status, t.created_at as "createdAt", t.due_at as "dueAt", t.escalation_level as level,
       (${EMERGENCY.URGENT} and not ${EMERGENCY.RESOLVED()}) as emergency,
       case when not ${onHold('$3')} then s.not_taken_minutes end as "notTakenMinutes", s.director_after_minutes as "directorAfterMinutes"
     from core.tasks t join core.services s on s.id = t.service_id
     where t.status in ('new', 'assigned', 'in_progress') and not t.quiet
       and ($2::uuid is null or t.id > $2)
     order by t.id limit $1
     for no key update of t skip locked`,
    [limit, after, now.toISOString()],
  );
  return rows;
}

export async function setLevel(db: Queryable, id: string, level: number, raised: boolean): Promise<void> {
  await db.query(
    `update core.tasks set escalation_level = $2::smallint,
       escalated_at = case when $3 then now() when $2::smallint = 0 then null else escalated_at end,
       updated_at = now()
     where id = $1`,
    [id, level, raised],
  );
}

export async function organizationIds(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(`select id from core.organizations order by id`);
  return rows.map((r) => r.id);
}
