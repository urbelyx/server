// «Возможная авария»: много обращений по одному дому за короткое время.
import type { Queryable } from '../../../db/pool.ts';
import { EMERGENCY, type HazardKind } from '../../hazard/index.ts';

const { LIVE, OPEN_SIGNAL, OPENS, RESOLVED, URGENT } = EMERGENCY;

export interface HouseRequest {
  id: string;
  /** null и тогда, когда прежняя авария устранена или работа по подтверждённой вся сдана: новые обращения — новая авария. */
  group: string | null;
  reports: number;
  open: boolean;
  /** Входит в аварию, которую уже подтвердил человек. */
  confirmed: boolean;
}

const OPEN = (x: string) => `${x}.status in ('new', 'assigned', 'in_progress')`;

/** Человек подтвердил аварию, к которой относится задача x, и сигнал о ней ещё идёт. */
const KNOWN = (x: string) => `exists (select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null
  and s.confirmed_at is not null and s.subject_id = coalesce(${x}.emergency_group, ${x}.id))`;

/** Работа по аварии задачи x ещё идёт. Всё сдано и ждёт приёмки — новое обращение значит, что беда вернулась. */
const UNDER_WAY = (x: string) => `exists (select 1 from core.tasks w
  where coalesce(w.emergency_group, w.id) = coalesce(${x}.emergency_group, ${x}.id) and ${OPEN('w')})`;

const CONFIRMED = (x: string) => `(${KNOWN(x)} and ${UNDER_WAY(x)})`;

/** Обращение людей, а не работа, которую организация выдала сама (отключение и подключение электроэнергии). */
const IS_REQUEST = `not exists (select 1 from core.task_field_work f where f.task_id = core.tasks.id)`;

/**
 * Обращения (задачи) по дому в окне времени вокруг момента, кроме отменённых и тихих — под блокировкой строк.
 * Блокировка нужна, чтобы считать по свежему состоянию: если переразбор в другой транзакции как раз делает
 * эти задачи тихими, запрос дождётся его и перепроверит условие. Порядок блокировки — как у переразбора.
 */
export async function houseRequests(
  db: Queryable,
  houseId: string,
  from: string,
  to: string,
): Promise<HouseRequest[]> {
  const { rows } = await db.query<HouseRequest>(
    `select id, case when ${RESOLVED('core.tasks')} or (${KNOWN('core.tasks')} and not ${UNDER_WAY('core.tasks')}) then null else emergency_group end as "group", reports, status in ('new', 'assigned', 'in_progress') as open,
       ${CONFIRMED('core.tasks')} as confirmed from core.tasks
     where house_id = $1::uuid and received_at between $2 and $3 and status <> 'cancelled' and not quiet and outage_link is null and ${IS_REQUEST}
     order by received_at, id for update`,
    [houseId, from, to],
  );
  return rows;
}

/**
 * Одна проверка «возможной аварии» на дом за раз: два одновременных новых обращения по дому
 * иначе не видят друг друга (каждое ещё не записано) и оба насчитывают меньше порога.
 */
export async function lockHouse(db: Queryable, houseId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('emergency:' || $1, 0))`, [houseId]);
}

/**
 * Новая опасность не прячется за уже идущей аварией: «пахнет газом» при подтверждённой аварии отопления — своя авария.
 * Молча присоединяется только обращение без признака опасности или с тем же, что уже есть в группе. О людях
 * (заперт, плохо, застрял в лифте) и «есть опасность» без уточнения сообщаем всегда: это может быть другой человек.
 */
const SAME_DANGER = `(n.hazard is null or (n.hazard not in ('trapped', 'medical', 'lift_trapped', 'reported') and exists (
  select 1 from core.tasks y where coalesce(y.emergency_group, y.id) = coalesce(x.emergency_group, x.id) and y.id <> n.id and y.hazard = n.hazard
    and ${OPEN('y')})))`;

/**
 * Присоединить задачу к подтверждённой аварии этого дома с тем же видом работ. Работа по ней уже идёт, поэтому
 * новое обращение никого не будит. Сколько прошло времени, не важно: авария идёт, пока в работе хоть одна её задача.
 */
export async function joinConfirmed(db: Queryable, taskId: string, houseId: string): Promise<string | null> {
  const { rows } = await db.query<{ group: string }>(
    `with a as (
       select coalesce(x.emergency_group, x.id) as id from core.tasks x join core.tasks n on n.id = $1
       where x.house_id = $2 and x.id <> $1 and x.work_type_id = n.work_type_id and ${SAME_DANGER} and ${CONFIRMED('x')} order by x.received_at limit 1),
     first as (update core.tasks set emergency_group = a.id from a where core.tasks.id = a.id and emergency_group is null)
     update core.tasks t set emergency_group = a.id, updated_at = now() from a
     where t.id = $1 and t.emergency_group is null and not t.quiet returning a.id as "group"`, [taskId, houseId]);
  return rows[0]?.group ?? null;
}

/**
 * В открытой задаче появилась новая опасность. Если её аварию уже приняли, подтвердили или устранили, те люди знают о другой беде:
 * задача выходит в свою группу, и о ней сообщит новый сигнал. Непринятый сигнал и так повторяется — его ступени не сбиваем.
 * О той же опасности, над которой уже работают соседи по группе, второй раз не сообщаем (кроме опасности для людей).
 * Версия растёт: кто открыл карточку раньше, не примет и не закроет заявку, не увидев опасности.
 */
export async function setDanger(db: Queryable, taskId: string, danger: HazardKind, stored: HazardKind): Promise<void> {
  await db.query(
    `update core.tasks t set hazard = $3, version = t.version + 1, updated_at = now(), emergency_group = case when ${RESOLVED()} then gen_random_uuid() when exists (
         select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null and (s.accepted_by is not null or s.confirmed_at is not null)
           and s.subject_id = coalesce(t.emergency_group, t.id))
       and ($2 in ('trapped', 'medical', 'lift_trapped') or not exists (
         select 1 from core.tasks y where y.emergency_group = t.emergency_group and y.id <> t.id and y.hazard = $2 and ${OPEN('y')}))
       then gen_random_uuid() else t.emergency_group end
     where t.id = $1`, [taskId, danger, stored]);
}

/**
 * Пометить задачи одной группой; открытые поднять не ниже начальника службы (уровень 2). Уже помеченные не трогаем:
 * иначе каждый новый звонок из пачки переписывал бы все заявки дома (и менял бы их версию у тех, кто смотрит карточку).
 */
export async function markEmergency(db: Queryable, ids: string[], group: string | null): Promise<string | null> {
  const { rows } = await db.query<{ group: string }>(
    `with g as (select coalesce($2::uuid, gen_random_uuid()) as id),
     marked as (
       update core.tasks t set emergency_group = g.id,
         escalated_at = case when t.status in ('new', 'assigned', 'in_progress') and t.escalation_level < 2
                             then now() else t.escalated_at end,
         escalation_level = case when t.status in ('new', 'assigned', 'in_progress')
                                 then greatest(t.escalation_level, 2) else t.escalation_level end,
         updated_at = now()
       from g where t.id = any($1::uuid[]) and not t.quiet
         and (t.emergency_group is distinct from g.id or (t.escalation_level < 2 and t.status in ('new', 'assigned', 'in_progress')))
       returning t.id)
     select g.id as "group" from g
     where exists (select 1 from marked) or exists (select 1 from core.tasks t where t.id = any($1::uuid[]) and not t.quiet and t.emergency_group = g.id)`,
    [ids, group],
  );
  // Задачи могли стать тихими после того, как их отобрали (переразбор в другой транзакции).
  return rows[0]?.group ?? null;
}

/** По задаче идёт авария: сигнал действует или ещё только откроется проходом. Пока так, принять работу нельзя. */
export async function emergencyActive(db: Queryable, taskId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from core.tasks t join core.organizations o on o.id = t.org_id
     where t.id = $1 and ${LIVE} and ${URGENT} and (${OPEN_SIGNAL} or ${OPENS('clock_timestamp()')})`, [taskId]);
  return (rowCount ?? 0) > 0;
}

/** Аварию этой задачи человек уже отметил устранённой: та же опасность в новых словах — новая. */
export async function emergencyResolved(db: Queryable, taskId: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.tasks t where t.id = $1 and ${RESOLVED()}`, [taskId]);
  return (rowCount ?? 0) > 0;
}

/** Сколько в группе обращений (задача из домового чата — сразу несколько), которые считаются для «возможной аварии» (не тихие, не отменённые). */
export async function groupSize(db: Queryable, group: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select coalesce(sum(reports), 0)::int as n from core.tasks where emergency_group = $1 and not quiet and status <> 'cancelled'`, [group]);
  return rows[0]!.n;
}

/** Снять группу со всех её задач. Уровень подъёма пересчитает фоновая проверка. */
export async function dissolveGroup(db: Queryable, group: string): Promise<void> {
  await db.query(`update core.tasks set emergency_group = null, updated_at = now() where emergency_group = $1`, [group]);
}

/** Жителей стало больше: поднять число обращений открытой задачи (никогда не уменьшается). null — менять нечего. */
export async function raiseReports(
  db: Queryable, taskId: string, reports: number,
): Promise<{ houseId: string; receivedAt: string; group: string | null } | null> {
  const { rows } = await db.query<{ houseId: string; receivedAt: string; group: string | null }>(
    `update core.tasks set reports = $2, updated_at = now()
     where id = $1 and reports < $2 and status in ('new', 'assigned', 'in_progress') and house_id is not null
     returning house_id as "houseId", received_at as "receivedAt", case when not ${RESOLVED('core.tasks')} then emergency_group end as "group"`,
    [taskId, reports]);
  return rows[0] ?? null;
}
