// Опасности глазами предыдущей версии ядра: отдельных записей у неё нет, она считает их по журналу заявок. По тем же записям журнала
// эта версия узнаёт, что сделала предыдущая, и для неё же оставляет свои решения: на неё можно вернуться.
import type { Queryable } from '../../../db/pool.ts';
import type { DangerCode } from '../../dangers/index.ts';
import { EMERGENCY, type HazardKind } from '../../hazard/index.ts';

const { LIVE, OPENS, RESOLVED, URGENT } = EMERGENCY;

/** Что в журнале заявки назвали или закончили. Виды — прежними словами, requests — много обращений по дому. */
export interface Fact {
  taskId: string;
  at: Date;
  actorId: string | null;
  action: string;
  named: string[];
  ended: string[];
  /** Записала эта версия (dangerIds): в записях опасностей это уже есть. */
  ours: boolean;
}

/** По каждой заявке, старые сверху. */
export async function factsOf(db: Queryable, taskIds: string[]): Promise<Map<string, Fact[]>> {
  const facts = new Map<string, Fact[]>(taskIds.map((id) => [id, []]));
  if (!taskIds.length) return facts;
  const { rows } = await db.query<Fact>(
    `select j.object_id as "taskId", j.created_at as at, j.actor_id as "actorId", j.action, j.details ? 'dangerIds' as ours,
       case when j.details ? 'dangersEnded' then '[]'::jsonb when j.details ? 'dangers' then j.details->'dangers'
         when j.details ? 'hazard' then jsonb_build_array(j.details->'hazard') else '["requests"]'::jsonb end as named,
       coalesce(j.details->'dangersEnded', '[]'::jsonb) as ended
     from audit.journal j where j.object_type = 'task' and j.object_id = any($1::text[])
       and (j.details ?| array['dangersEnded', 'dangers', 'hazard'] or j.action = 'tasks.possible_emergency')
     order by j.created_at, j.id`, [taskIds]);
  for (const r of rows) facts.get(r.taskId)!.push(r);
  return facts;
}

export interface Alarmed {
  id: string;
  subject: string;
  grouped: boolean;
  hazard: HazardKind | null;
  source: 'manual' | 'call' | 'messenger';
  createdAt: Date;
  /** О ней уже идёт сигнал. */
  called: boolean;
  /** В сигнале есть новое, о чём ещё не сообщили. */
  bumped: boolean;
}

/** Заявки, об аварии которых предыдущая версия зовёт или позвала бы людей, — под блокировкой до конца переноса. */
export async function alarmed(db: Queryable): Promise<Alarmed[]> {
  await db.query(`select 1 from core.signals where kind = 'emergency' and ended_at is null order by id for no key update`);
  const { rows } = await db.query<Alarmed>(
    `select t.id, coalesce(t.emergency_group, t.id) as subject, t.emergency_group is not null as grouped, t.hazard, t.source_kind as source, t.created_at as "createdAt",
       s.id is not null as called, coalesce(s.bumped, false) as bumped
     from core.tasks t join core.organizations o on o.id = t.org_id
       left join core.signals s on s.kind = 'emergency' and s.ended_at is null and s.subject_id = coalesce(t.emergency_group, t.id)
     where ${LIVE} and ${URGENT} and not ${RESOLVED()} and (s.id is not null or ${OPENS('now()')}) order by t.received_at, t.id for no key update of t`);
  return rows;
}

/** Все заявки этих аварий, закрытые тоже: о «много обращений» запись есть только у одной из них. */
export async function membersOf(db: Queryable, subjects: string[]): Promise<{ id: string; subject: string }[]> {
  const { rows } = await db.query<{ id: string; subject: string }>(
    `select t.id, coalesce(t.emergency_group, t.id) as subject from core.tasks t where t.emergency_group = any($1::uuid[]) or t.id = any($1::uuid[])`, [subjects]);
  return rows;
}

export interface KeptReport {
  dangerId: string;
  kind: DangerCode;
  reportId: string;
  taskId: string;
  at: Date;
  /** Когда эта заявка перестала о ней говорить: закончили или обращение ушло к другой. */
  over: Date | null;
  live: boolean;
  /** Группа обращений заявки сейчас. */
  group: string | null;
  /** Аварию этой заявки отметили устранённой. */
  resolved: boolean;
}

const KEPT = `select d.id as "dangerId", d.kind, r.id as "reportId", r.task_id as "taskId", r.last_at as at, coalesce(r.left_at, d.ended_at) as over,
    ${LIVE} as live, t.emergency_group as "group", ${RESOLVED()} as resolved
  from core.dangers d join core.danger_reports r on r.danger_id = d.id join core.tasks t on t.id = r.task_id`;

/** Незаконченные опасности и обращения о них. */
export async function openReports(db: Queryable): Promise<KeptReport[]> {
  return (await db.query<KeptReport>(`${KEPT} where d.ended_at is null and r.left_at is null order by d.id, r.id`)).rows;
}

/** Всё, что записано об этих заявках, и законченное тоже. */
export async function reportsOf(db: Queryable, taskIds: string[]): Promise<KeptReport[]> {
  return (await db.query<KeptReport>(`${KEPT} where r.task_id = any($1::uuid[]) order by d.id, r.id`, [taskIds])).rows;
}
