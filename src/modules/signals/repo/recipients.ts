import type { Queryable } from '../../../db/pool.ts';
import type { SignalKind, SignalTarget } from '../../settings/index.ts';

export type Reason = SignalTarget | 'reserve';

export interface Recipient {
  personId: string;
  reason: Reason;
}

export async function addRecipients(db: Queryable, orgId: string, signalId: string, step: number, round: number, list: Recipient[], now: Date): Promise<void> {
  await db.query(
    `insert into core.signal_recipients (org_id, signal_id, person_id, reason, step, round, created_at, try_at)
     select $1, $2, p, r, $5, $6, $7, $7 from unnest($3::uuid[], $4::text[]) as x(p, r) on conflict do nothing`,
    [orgId, signalId, list.map((x) => x.personId), list.map((x) => x.reason), step, round, now.toISOString()]);
}

export interface Todo {
  id: string;
  signalId: string;
  personId: string;
  kind: SignalKind;
  taskId: string | null;
  subjectId: string;
  step: number;
  round: number;
  /** Когда человека позвали; то же время — `notifiedAt` в списке сигналов. */
  calledAt: Date;
  reports: number;
  handover: boolean;
  /** Этого человека по этому сигналу уже звали. */
  again: boolean;
}

/** Пока отправка не удаётся, пробуем всё реже, но не реже раза в столько секунд. Аварии — чаще: связь вернулась, а люди ещё не знают. */
const SLOWEST_SEC = `case when s.kind = 'emergency' then 30 else 300 end`;

/**
 * Взять в отправку то, что ещё не ушло на телефон, аварийное — первым. Попытка записывается заранее: упадёт сервер — повторит следующий запуск.
 * Принятый сигнал остальным больше не шлётся, кроме обращений уже после приёма (аварию передали в новую службу); человеку идёт только последнее обращение, старые гаснут.
 */
export async function claimTodo(db: Queryable, now: Date, limit: number): Promise<Todo[]> {
  await db.query(
    `update core.signal_recipients r set outcome = 'expired' from core.signals s
     where s.id = r.signal_id and r.outcome is null
       and (s.ended_at is not null or (s.accepted_by is not null and s.accepted_by <> r.person_id and r.created_at <= s.accepted_at)
         or exists (select 1 from core.signal_recipients n where n.signal_id = r.signal_id and n.person_id = r.person_id and n.round > r.round))`);
  const { rows } = await db.query<Todo>(
    `with todo as (
       select r.id from core.signal_recipients r join core.signals s on s.id = r.signal_id where r.outcome is null and r.try_at <= $1
       order by (s.kind = 'emergency') desc, r.try_at limit $2 for update of r skip locked)
     update core.signal_recipients r set attempts = r.attempts + 1,
       try_at = $1::timestamptz + make_interval(secs => least(${SLOWEST_SEC}, 10 * power(2, least(r.attempts, 5))::int))
     from todo, core.signals s where r.id = todo.id and s.id = r.signal_id
     returning r.id, r.signal_id as "signalId", r.person_id as "personId", s.kind, s.task_id as "taskId", s.subject_id as "subjectId", r.step, r.round, r.created_at as "calledAt", s.reports,
       s.handover_from is not null as handover, exists (
         select 1 from core.signal_recipients p where p.signal_id = r.signal_id and p.person_id = r.person_id and p.round < r.round) as again`,
    [now.toISOString(), limit]);
  return rows.sort((a, b) => Number(b.kind === 'emergency') - Number(a.kind === 'emergency'));
}

/** До этих очередь не дошла: Firebase замолчал на другом. Попытки у них не было, и ждать дольше они не должны. */
export async function putBack(db: Queryable, ids: string[], now: Date): Promise<void> {
  if (!ids.length) return;
  await db.query(`update core.signal_recipients set attempts = greatest(0, attempts - 1), try_at = $2 where id = any($1::uuid[]) and outcome is null`, [ids, now.toISOString()]);
}

export async function setOutcome(db: Queryable, ids: string[], outcome: 'sent' | 'no_device', now: Date): Promise<void> {
  if (!ids.length) return;
  await db.query(
    `update core.signal_recipients set outcome = $2, sent_at = case when $2 = 'sent' then $3::timestamptz end where id = any($1::uuid[])`,
    [ids, outcome, now.toISOString()]);
}

/** Кому из людей сигнал уже показан. */
export async function isRecipient(db: Queryable, signalId: string, personId: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.signal_recipients where signal_id = $1 and person_id = $2 limit 1`, [signalId, personId]);
  return (rowCount ?? 0) > 0;
}

/** Все, кому сигнал уже уходил, кроме отключённых. */
export async function calledSoFar(db: Queryable, signalId: string): Promise<Recipient[]> {
  const { rows } = await db.query<Recipient>(
    `select distinct on (r.person_id) r.person_id as "personId", r.reason from core.signal_recipients r join core.people p on p.id = r.person_id and p.active
     where r.signal_id = $1 order by r.person_id, r.round desc`, [signalId]);
  return rows;
}
