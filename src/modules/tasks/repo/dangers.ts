// Опасности глазами заявки: что в ней называли, пометка на ней и её место в аварии. Сами опасности ведёт модуль dangers.
import type { Queryable } from '../../../db/pool.ts';
import type { FormerKind } from '../../dangers/index.ts';
import { EMERGENCY, type HazardKind } from '../../hazard/index.ts';

const { RESOLVED } = EMERGENCY;
const SUBJECT = (x: string) => `coalesce(${x}.emergency_group, ${x}.id)`;

/**
 * Все опасности, которые по задаче когда-либо называли: «снова пахнет» понятно только тому, кто знает, что пахло газом. По журналу:
 * там и то, что было до отдельных записей. dangerKinds — точный вид, dangers и hazard — прежними словами.
 */
export async function everNamed(db: Queryable, taskId: string): Promise<HazardKind[]> {
  const { rows } = await db.query<{ kind: HazardKind }>(
    `select distinct k.kind from audit.journal j cross join lateral jsonb_array_elements_text(
       coalesce(j.details->'dangerKinds', j.details->'dangers', jsonb_build_array(j.details->'hazard'))) k(kind)
     where j.object_type = 'task' and j.object_id = $1 and j.details ?| array['dangers', 'hazard']`, [taskId]);
  return rows.map((r) => r.kind);
}

export interface DangerState {
  /** Аварию этой задачи человек уже отметил устранённой. */
  resolved: boolean;
  /** Сигнал о ней кто-то принял или подтвердил. */
  heard: boolean;
  /** Её подтвердил человек. */
  confirmed: boolean;
}

export async function dangerState(db: Queryable, taskId: string): Promise<DangerState> {
  const { rows } = await db.query<DangerState>(
    `select ${RESOLVED()} as resolved, coalesce(s.accepted_by is not null or s.confirmed_at is not null, false) as heard,
       s.confirmed_at is not null as confirmed
     from core.tasks t left join core.signals s on s.kind = 'emergency' and s.ended_at is null and s.subject_id = ${SUBJECT('t')} where t.id = $1`, [taskId]);
  return rows[0]!;
}

export interface Neighbours {
  /** Есть заявки, работа по которым ещё не принята. */
  unclosed: boolean;
  /** Работа ещё идёт. */
  open: boolean;
  /** Из непринятых есть заявка о другом доме, чем houseId. */
  elsewhere: boolean;
}

/** Другие заявки аварии этой задачи. */
export async function neighbours(db: Queryable, taskId: string, houseId: string | null = null): Promise<Neighbours> {
  const { rows } = await db.query<Neighbours>(
    `select coalesce(bool_or(y.status not in ('closed', 'cancelled')), false) as unclosed,
       coalesce(bool_or(y.status in ('new', 'assigned', 'in_progress')), false) as open,
       coalesce(bool_or(y.status not in ('closed', 'cancelled') and y.house_id is distinct from $2::uuid), false) as elsewhere
     from core.tasks n join core.tasks y on y.emergency_group = n.emergency_group and y.id <> n.id and not y.quiet where n.id = $1`, [taskId, houseId]);
  return rows[0]!;
}

/** Занять заявки по порядку номеров: пока решаем, что их опасности ведут и чужую, их никто не уведёт в другой дом и не закроет. */
export async function lockTasks(db: Queryable, taskIds: string[]): Promise<void> {
  for (const id of [...new Set(taskIds)].sort()) await db.query('select 1 from core.tasks where id = $1 for no key update', [id]);
}

/** Отметить опасность на задаче; split — вывести задачу в свою группу, чтобы о ней сообщил новый сигнал. */
export async function markDanger(db: Queryable, taskId: string, hazard: FormerKind, split: boolean, bump: boolean): Promise<void> {
  await db.query(
    `update core.tasks set hazard = $2, emergency_group = case when $3 then gen_random_uuid() else emergency_group end,
       version = version + case when $4 then 1 else 0 end, updated_at = now() where id = $1`, [taskId, hazard, split, bump]);
}

/** Опасности задачи закончились не все: пометка — по самой опасной из оставшихся. */
export async function setHazard(db: Queryable, taskId: string, hazard: FormerKind | null, leave: boolean): Promise<void> {
  await db.query(
    `update core.tasks set hazard = $2, emergency_group = case when $3 then null else emergency_group end, updated_at = now() where id = $1`,
    [taskId, hazard, leave]);
}

/**
 * Одна отмена на аварию за раз: две последние заявки, отменяемые одновременно, иначе каждая понадеялась бы на другую.
 * Вызывать дважды: до строки своей задачи — чтобы две отмены не ждали друг друга по кругу, и после — вдруг заявка успела сменить аварию.
 */
export async function lockSubject(db: Queryable, taskId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('emergency-end:' || ${SUBJECT('t')}::text, 0)) from core.tasks t where t.id = $1`, [taskId]);
}

/** За какое время слова об одной заявке складываются в одну мысль. */
const TOGETHER = "interval '12 hours'";
const LAST = 6;

/**
 * С чем читать новые слова об этой заявке, от первых к последним: с чего она началась и недавние слова — записи сотрудников и сообщения жителя.
 * Начало (описание и первый текст) в счёт недавних не входит: сколько бы ни написали потом, речь о нём. Для жителя (byResident) оно и не
 * устаревает: он пишет о своей беде и через неделю, и когда заявку закрыли. Без said — его ещё читают.
 */
export async function recentWords(db: Queryable, taskId: string, said: string, byResident: boolean): Promise<string[]> {
  const { rows } = await db.query<{ text: string }>(
    `select x.text from (
       -- Первый текст отдельно: в описании после него строки программы, и «прямо на щиток» к «течёт с потолка» уже не примыкает.
       select f.text, t.received_at as at, f.n from core.tasks t cross join lateral (values (t.description, 1), (t.original_text, 2)) f(text, n)
       where t.id = $1 and ($3 or t.received_at > now() - ${TOGETHER})
       union all (select w.text, w.at, 3 from (
         select n.text, n.created_at as at from core.task_notes n where n.task_id = $1
         union all select w.note, w.set_at from core.task_waits w where w.task_id = $1 and w.note is not null
         union all select m.text, m.created_at from channel.task_messages m where m.task_id = $1 and m.side = 'resident') w
         where w.at > now() - ${TOGETHER} and btrim(w.text) <> btrim($2) order by w.at desc limit ${LAST})) x
     where btrim(x.text) <> btrim($2) order by x.at, x.n`, [taskId, said, byResident]);
  return rows.map((r) => r.text);
}

/** Всё, что об этой заявке уже говорили до нынешнего сообщения: с этим сравнивают, повтор оно или новость. */
export async function earlierWords(db: Queryable, taskId: string): Promise<string[]> {
  const { rows } = await db.query<{ text: string }>(
    `select x.text from (
       select x.text, t.received_at as at from core.tasks t cross join lateral (values (t.description), (t.original_text), (t.title)) x(text) where t.id = $1
       union all select n.text, n.created_at from core.task_notes n where n.task_id = $1 and n.created_at < now()
       union all select w.note, w.set_at from core.task_waits w where w.task_id = $1 and w.note is not null
       union all select m.text, m.created_at from channel.task_messages m where m.task_id = $1 and m.side = 'resident' and m.created_at < now()) x
     where btrim(x.text) <> '' order by x.at desc limit 50`, [taskId]);
  return rows.map((r) => r.text);
}
