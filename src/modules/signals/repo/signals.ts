import type { Queryable } from '../../../db/pool.ts';
import type { SignalKind } from '../../settings/index.ts';

export interface SignalRow {
  id: string;
  kind: SignalKind;
  subjectId: string;
  taskId: string | null;
  serviceId: string;
  personIds: string[];
  openedAt: Date;
  step: number;
  round: number;
  nextAt: Date;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  acceptedOnDuty: boolean;
  handoverFrom: string | null;
  confirmedAt: Date | null;
  bumped: boolean;
  noDuty: boolean;
  unreached: boolean;
  endedAt: Date | null;
}

const COLS = `id, kind, subject_id as "subjectId", task_id as "taskId", service_id as "serviceId", person_ids as "personIds",
  opened_at as "openedAt", step, round, next_at as "nextAt", accepted_by as "acceptedBy", accepted_at as "acceptedAt",
  accepted_on_duty as "acceptedOnDuty", handover_from as "handoverFrom", confirmed_at as "confirmedAt", bumped,
  no_duty as "noDuty", unreached, ended_at as "endedAt"`;

export interface NewSignal {
  orgId: string;
  kind: SignalKind;
  /** Нет, если сигнал не о задаче. */
  taskId: string | null;
  subjectId: string;
  serviceId: string;
  /** Получатели, названные прямо (цель «person»). */
  personIds?: string[];
}

/** Открыть сигнал. Уже открыт такой же — вернуть его, никого заново не оповещая. */
export async function insertSignal(db: Queryable, s: NewSignal): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.signals (org_id, kind, subject_id, task_id, service_id, person_ids) values ($1, $2, $3, $4, $5, $6)
     on conflict (org_id, kind, subject_id) where ended_at is null do update set kind = excluded.kind returning id`,
    [s.orgId, s.kind, s.subjectId, s.taskId, s.serviceId, s.personIds ?? []],
  );
  return rows[0]!.id;
}

export async function endSignals(db: Queryable, kind: SignalKind, subjectId: string, reason: string): Promise<number> {
  const { rowCount } = await db.query(
    `update core.signals set ended_at = now(), end_reason = $3 where kind = $1 and subject_id = $2 and ended_at is null`,
    [kind, subjectId, reason]);
  return rowCount ?? 0;
}

export async function endSignal(db: Queryable, id: string, reason: string): Promise<void> {
  await db.query(`update core.signals set ended_at = now(), end_reason = $2 where id = $1 and ended_at is null`, [id, reason]);
}

export async function lockSignal(db: Queryable, id: string): Promise<SignalRow | null> {
  const { rows } = await db.query<SignalRow>(`select ${COLS} from core.signals where id = $1 for update`, [id]);
  return rows[0] ?? null;
}

/** Идущие сигналы этих аварий, по порядку номеров: так же их занимает проверка причин. */
export async function lockEmergencies(db: Queryable, subjects: string[]): Promise<SignalRow[]> {
  const { rows } = await db.query<SignalRow>(
    `select ${COLS} from core.signals where kind = 'emergency' and ended_at is null and subject_id = any($1::uuid[]) order by id for update`, [subjects]);
  return rows;
}

/** Открытый сигнал этого вида о задаче. */
export async function openFor(db: Queryable, kind: SignalKind, taskId: string): Promise<SignalRow | null> {
  const { rows } = await db.query<SignalRow>(
    `select ${COLS} from core.signals where kind = $1 and task_id = $2 and ended_at is null for update`, [kind, taskId]);
  return rows[0] ?? null;
}

/**
 * Что пора разобрать: подошёл срок, есть новое (repo/sweep.ts, followNews) или сигнал кем-то принят (вдруг его смена кончилась).
 * Аварии первыми. Занятые другим сервером или действием человека пропускаются до следующего запуска.
 */
export async function lockDue(db: Queryable, now: Date, limit: number, skip: string[]): Promise<SignalRow[]> {
  const { rows } = await db.query<SignalRow>(
    `select ${COLS} from core.signals
     where ended_at is null and (next_at <= $1 or bumped or accepted_by is not null) and id <> all($3::uuid[])
     order by (kind = 'emergency') desc, (accepted_by is null) desc, next_at, id limit $2 for update skip locked`,
    [now.toISOString(), limit, skip],
  );
  return rows;
}

export interface StepChange {
  step: number;
  nextAt: Date;
  noDuty: boolean;
  unreached: boolean;
}

/** Ступень пройдена: следующая — в nextAt. */
export async function saveStep(db: Queryable, id: string, c: StepChange): Promise<number> {
  const { rows } = await db.query<{ round: number }>(
    `update core.signals set step = $2, next_at = $3, no_duty = $4, unreached = $5, round = round + 1, bumped = false
     where id = $1 returning round`,
    [id, c.step, c.nextAt.toISOString(), c.noDuty, c.unreached]);
  return rows[0]!.round;
}

/** Отложить без смены ступени: нерабочее время или дело движется. */
export async function postpone(db: Queryable, id: string, nextAt: Date): Promise<void> {
  await db.query(`update core.signals set next_at = $2, bumped = false where id = $1`, [id, nextAt.toISOString()]);
}

/** Новое разобрано, звать никого не нужно: ступень и срок прежние. */
export async function calm(db: Queryable, id: string): Promise<void> {
  await db.query(`update core.signals set bumped = false where id = $1`, [id]);
}

/** Сообщить тому, кто уже принял (сказали снова или прибавились обращения): новый раунд, срок проверки прежний. */
export async function nextRound(db: Queryable, id: string): Promise<number> {
  const { rows } = await db.query<{ round: number }>(
    `update core.signals set round = round + 1, bumped = false where id = $1 returning round`, [id]);
  return rows[0]!.round;
}

export async function accept(db: Queryable, id: string, personId: string, onDuty: boolean, controlAt: Date): Promise<void> {
  await db.query(
    `update core.signals set accepted_by = $2, accepted_at = now(), accepted_on_duty = $3, next_at = $4, handover_from = null,
       unreached = false, bumped = false where id = $1`,
    [id, personId, onDuty, controlAt.toISOString()]);
}

/** Снова открыть принятый сигнал. fromStart — с первой ступени (передача), иначе ступень прежняя. from — кто его вёл, если передают. */
export async function reopen(db: Queryable, id: string, from: string | null, fromStart: boolean, nextAt: Date): Promise<void> {
  await db.query(
    `update core.signals set accepted_by = null, accepted_at = null, accepted_on_duty = false, handover_from = $2,
       step = case when $3 then -1 else step end, next_at = $4 where id = $1`,
    [id, from, fromStart, nextAt.toISOString()]);
}

export async function confirm(db: Queryable, id: string, personId: string): Promise<void> {
  await db.query(`update core.signals set confirmed_by = $2, confirmed_at = now(), bumped = false where id = $1 and confirmed_at is null`, [id, personId]);
}
