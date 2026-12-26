import type { Queryable } from '../../../db/pool.ts';
import { IN_DANGER } from '../../dangers/index.ts';
import type { WaitReason } from '../repo/waits.ts';
import type { TaskStatus } from './rules.ts';

/** Сведения о задаче для уведомления сотруднику: без адреса, телефона и текста жителя. */
export interface PushBrief {
  id: string;
  number: number;
  status: TaskStatus;
  quiet: boolean;
  serviceId: string;
  assigneeId: string | null;
  workTypeTitle: string | null;
  /** Опасность не закончена: о такой задаче зовёт сигнал «авария». Устранили или это запись из прошлого — пусто: заявка идёт обычным порядком. */
  hazard: string | null;
  /** Отложена: чего ждёт и до какого дня. */
  wait: { reason: WaitReason; until: string } | null;
}

export async function pushBriefs(db: Queryable, ids: string[]): Promise<Map<string, PushBrief>> {
  if (ids.length === 0) return new Map();
  const { rows } = await db.query<PushBrief>(
    `select t.id, t.number::int as number, t.status, t.quiet, t.service_id as "serviceId", t.assignee_id as "assigneeId",
       case when ${IN_DANGER()} then t.hazard end as hazard,
       (select json_build_object('reason', w.reason, 'until', to_char(w.until, 'YYYY-MM-DD')) from core.task_waits w where w.task_id = t.id and w.ended_at is null) as wait,
       (select w.title from core.work_types w where w.id = t.work_type_id) as "workTypeTitle"
     from core.tasks t where t.id = any($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((r) => [r.id, r]));
}
