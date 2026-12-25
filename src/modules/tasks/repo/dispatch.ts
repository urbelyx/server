// Строки подбора (core.task_dispatch): одна на заявку, cycle — номер подбора.
import type { Queryable } from '../../../db/pool.ts';
import type { DispatchReason, DispatchState } from '../service/dispatch-rules.ts';

export interface DispatchRow {
  taskId: string;
  cycle: number;
  state: DispatchState;
  firstOfferAt: Date | null;
  widenedAt: Date | null;
  waitingUntil: Date | null;
  countingFrom: Date | null;
  alerts: DispatchReason[];
  startedAt: Date;
  reason: DispatchReason | null;
  /** Из заявки и службы — чтобы не читать их по одной. */
  serviceId: string;
  workTypeId: string | null;
  dueAt: Date;
  taskStatus: string;
  emergency: boolean;
  onDuty: boolean;
  /** Сложность, поправленная человеком; пусто — по виду работ. */
  complexity: number | null;
}

const COLS = `d.task_id as "taskId", d.cycle, d.state, d.first_offer_at as "firstOfferAt", d.widened_at as "widenedAt",
  d.waiting_until as "waitingUntil", d.counting_from as "countingFrom", d.alerts, d.started_at as "startedAt", d.reason,
  t.service_id as "serviceId", t.work_type_id as "workTypeId", t.due_at as "dueAt", t.status as "taskStatus",
  (t.emergency_group is not null or t.hazard is not null) as emergency, s.delivery_mode = 'on_duty' as "onDuty", t.complexity`;
const FROM = `from core.task_dispatch d join core.tasks t on t.id = d.task_id join core.services s on s.id = t.service_id`;

/**
 * Один подборщик в организации за раз: загрузка считается по всем заявкам, и двое одновременно отдали бы
 * одному человеку вдвое больше. Фоновая проверка не ждёт (вернётся через несколько секунд), отказ — ждёт.
 */
export async function tryLockDispatch(db: Queryable, orgId: string): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>(
    `select pg_try_advisory_xact_lock(hashtextextended('dispatch:' || $1, 0)) as ok`, [orgId]);
  return rows[0]!.ok;
}
export async function lockDispatch(db: Queryable, orgId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('dispatch:' || $1, 0))`, [orgId]);
}

/**
 * Выключение раздачи и всё, что выдаёт предложения или отвечает на них, не идут одновременно: выключение ждёт начатые
 * ответы, а следующие видят уже новую настройку. Порядок блокировок: заявка, подбор организации, эта — последней.
 */
export async function closeOfferGate(db: Queryable, orgId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('offers:' || $1, 0))`, [orgId]);
}
export async function enterOfferGate(db: Queryable, orgId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock_shared(hashtextextended('offers:' || $1, 0))`, [orgId]);
}

/** Раздаёт ли служба предложениями сейчас. Читать после enterOfferGate. */
export async function offersOn(db: Queryable, serviceId: string): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>(
    `select s.delivery_mode = 'on_duty' and coalesce((select task_offers from core.org_settings), false) as ok
     from core.services s where s.id = $1`, [serviceId]);
  return rows[0]?.ok ?? false;
}

/**
 * Заявки, к которым пора вернуться: поднятые выше, потом с ближайшим сроком. Занятые действием человека
 * пропускаются — подборщик никогда не ждёт строку заявки, поэтому взаимной блокировки с отказом нет.
 * off — раздачу в организации выключили. Тогда, как и у службы с другой доставкой, — все подборы, даже переданные людям,
 * но каждый один раз: после switchOff причина уже switched_off. Предложения отозваны, а подбор идёт (выключили и сразу
 * включили) — тоже пора.
 */
export async function lockDue(db: Queryable, now: Date, limit: number, off: boolean): Promise<DispatchRow[]> {
  const { rows } = await db.query<DispatchRow>(
    `select ${COLS} ${FROM}
     where (d.state in ('queued', 'waiting_shift', 'offering') and ($3 or s.delivery_mode <> 'on_duty' or d.next_run_at <= $1
         or (d.state = 'offering' and not exists (select 1 from core.task_offers o where o.task_id = d.task_id and o.status = 'offered'))))
       or (d.state in ('alerted', 'manual') and d.reason is distinct from 'switched_off' and ($3 or s.delivery_mode <> 'on_duty'))
     order by t.escalation_level desc, t.due_at, t.received_at, t.id limit $2
     for no key update of t, d skip locked`,
    [now, limit, off],
  );
  return rows;
}

export async function getDispatchForUpdate(db: Queryable, taskId: string): Promise<DispatchRow | null> {
  const { rows } = await db.query<DispatchRow>(`select ${COLS} ${FROM} where d.task_id = $1 for update of d`, [taskId]);
  return rows[0] ?? null;
}

/** То же для фоновой проверки: заявку, занятую действием человека, пропускаем. Подбор уже закончен — null. */
export async function lockOpen(db: Queryable, taskId: string): Promise<DispatchRow | null> {
  const { rows } = await db.query<DispatchRow>(
    `select ${COLS} ${FROM} where d.task_id = $1 and d.state <> 'closed' and t.status = 'new' for no key update of t, d skip locked`, [taskId]);
  return rows[0] ?? null;
}

/** Подборы по заявкам, которые стали аварийными: у аварии свой порядок. */
export async function urgentOpen(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select t.id from core.task_dispatch d join core.tasks t on t.id = d.task_id
     where d.state <> 'closed' and t.status = 'new' and (t.emergency_group is not null or t.hazard is not null)`);
  return rows.map((r) => r.id);
}

/** Начать подбор заново (или впервые): прежние отметки сброшены. */
export async function startCycle(db: Queryable, orgId: string, taskId: string, now: Date, activeUntil: Date): Promise<void> {
  await db.query(
    `insert into core.task_dispatch (task_id, org_id, state, next_run_at, active_until, started_at)
     values ($1, $2, 'queued', $3, $4, $3)
     on conflict (task_id) do update set cycle = core.task_dispatch.cycle + 1, state = 'queued', next_run_at = $3,
       active_until = $4, counting_from = null, first_offer_at = null, widened_at = null, waiting_until = null,
       alerts = '{}', reason = null, started_at = $3, closed_at = null`,
    [taskId, orgId, now, activeUntil],
  );
}

export interface DispatchChange {
  state: DispatchState;
  nextRunAt: Date | null;
  /** Не указано — прежнее. */
  activeUntil?: Date | null;
  countingFrom?: Date | null;
  firstOfferAt?: Date;
  widenedAt?: Date;
  waitingUntil?: Date | null;
}

export async function saveDispatch(db: Queryable, taskId: string, c: DispatchChange): Promise<void> {
  await db.query(
    `update core.task_dispatch set state = $2, next_run_at = $3,
       active_until = case when $4 then $5::timestamptz else active_until end,
       counting_from = case when $6 then $7::timestamptz else counting_from end,
       first_offer_at = coalesce($8, first_offer_at), widened_at = coalesce($9, widened_at),
       waiting_until = case when $10 then $11::timestamptz else waiting_until end
     where task_id = $1`,
    [taskId, c.state, c.nextRunAt, c.activeUntil !== undefined, c.activeUntil ?? null, c.countingFrom !== undefined, c.countingFrom ?? null,
      c.firstOfferAt ?? null, c.widenedAt ?? null, c.waitingUntil !== undefined, c.waitingUntil ?? null],
  );
}

/** Подбор окончен: заявку приняли, назначили, отменили или она стала аварийной. true — подбор был открыт. */
export async function closeRow(db: Queryable, taskId: string, now: Date): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.task_dispatch set state = 'closed', next_run_at = null, active_until = null, waiting_until = null,
       counting_from = $2, closed_at = $2
     where task_id = $1 and state <> 'closed'`,
    [taskId, now],
  );
  return (rowCount ?? 0) > 0;
}

/** Сообщили людям о причине; заявка с пометкой «нужен человек». */
export async function saveAlert(db: Queryable, taskId: string, reason: DispatchReason): Promise<void> {
  await db.query(`update core.task_dispatch set alerts = array_append(alerts, $2), reason = $2 where task_id = $1`, [taskId, reason]);
  await db.query(`update core.tasks set needs_attention = true, attention_reason = $2, updated_at = now() where id = $1`, [taskId, reason]);
}

/** Предложили исполнителям — человек больше не нужен (пометки, поставленные не подбором, не трогаются). */
export async function clearAlert(db: Queryable, taskId: string): Promise<void> {
  await db.query(
    `update core.tasks t set needs_attention = false, attention_reason = null, updated_at = now()
     from core.task_dispatch d where t.id = $1 and d.task_id = t.id and t.attention_reason = d.reason`, [taskId]);
  await db.query(`update core.task_dispatch set reason = null where task_id = $1`, [taskId]);
}

export interface DispatchTiming { active: boolean; countingFrom: string | null }

/** Для подъёма по срокам: идёт ли подбор сам и от какого времени считать «не взяли». */
export async function dispatchTiming(db: Queryable, taskIds: string[], now: Date): Promise<Map<string, DispatchTiming>> {
  if (taskIds.length === 0) return new Map();
  const { rows } = await db.query<DispatchTiming & { taskId: string }>(
    `select task_id as "taskId", counting_from as "countingFrom",
       state in ('queued', 'waiting_shift', 'offering') and coalesce(active_until > $2, false) as active
     from core.task_dispatch where task_id = any($1::uuid[])`,
    [taskIds, now],
  );
  return new Map(rows.map((r) => [r.taskId, r]));
}

/** Сложность одной заявки; null — вернуть по виду работ. Версию не меняет: чужое открытое действие не сбивается. */
export async function setComplexity(db: Queryable, id: string, value: number | null): Promise<void> {
  await db.query(`update core.tasks set complexity = $2, updated_at = now() where id = $1`, [id, value]);
}
