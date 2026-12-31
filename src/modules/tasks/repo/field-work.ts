// Задача по электроэнергии (core.task_field_work): что сделать, результат электромонтёра, «внесено в учётную систему».
import type { Queryable } from '../../../db/pool.ts';
import { OUTCOMES_JSON, type Outcome, type PowerKind } from '../service/field-rules.ts';

const d = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;

/**
 * Поле fieldWork задачи — подзапросом в SELECT задач (null у обычных задач).
 * Сумма долга — только в запросе того, у кого право debts.view (отметку ставит http/context.ts); решение владельца 31.12.
 */
export const FIELD_WORK_JSON = `(select json_build_object(
    'kind', f.kind,
    'action', case f.kind when 'cutoff' then 'Отключить электроэнергию' else 'Подключить электроэнергию' end,
    'debt', case when current_setting('app.sees_debts', true) = 'yes' then f.debt::float8 end, 'months', f.months, 'powerOffSince', ${d('f.power_off_since')},
    'noticeDeliveredOn', ${d('f.notice_delivered_on')}, 'noticeMethod', f.notice_method,
    'allowedFrom', ${d('f.notice_delivered_on + 20')},
    'requires', json_build_object('meterReading', true, 'sealNumber', f.kind = 'cutoff'),
    'outcomes', '${OUTCOMES_JSON}'::json,
    'result', case when f.outcome is null then null else json_build_object('outcome', f.outcome,
      'meterReading', f.meter_reading, 'sealNumber', f.seal_number, 'at', f.result_at) end,
    'enteredAt', f.entered_at)
  from core.task_field_work f where f.task_id = core.tasks.id)`;

export interface FieldWorkRow { kind: PowerKind; entered: boolean; reported: boolean }

export async function fieldWorkOf(db: Queryable, taskId: string): Promise<FieldWorkRow | null> {
  const { rows } = await db.query<FieldWorkRow>(
    `select kind, entered_at is not null as entered, outcome is not null as reported from core.task_field_work where task_id = $1`,
    [taskId],
  );
  return rows[0] ?? null;
}

export interface NewFieldWork {
  taskId: string; orgId: string; kind: PowerKind; accountId: string; debt: number; months: number;
  powerOffSince: string | null; noticeDeliveredOn: string | null; noticeMethod: string | null;
}

export async function insertFieldWork(db: Queryable, f: NewFieldWork): Promise<void> {
  await db.query(
    `insert into core.task_field_work (task_id, org_id, kind, account_id, debt, months, power_off_since, notice_delivered_on, notice_method)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [f.taskId, f.orgId, f.kind, f.accountId, f.debt, f.months, f.powerOffSince, f.noticeDeliveredOn, f.noticeMethod],
  );
}

export async function saveResult(db: Queryable, taskId: string, r: { outcome: Outcome; meterReading: string | null; sealNumber: string | null }) {
  await db.query(
    `update core.task_field_work set outcome = $2, meter_reading = $3, seal_number = $4, result_at = now(), entered_at = null where task_id = $1`,
    [taskId, r.outcome, r.meterReading, r.sealNumber],
  );
}

export async function markEntered(db: Queryable, taskId: string, by: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.task_field_work set entered_at = now(), entered_by = $2 where task_id = $1 and outcome is not null and entered_at is null`,
    [taskId, by],
  );
  return (rowCount ?? 0) > 0;
}

/** Открытая задача того же вида по помещению (номер) — вторую не выдаём. */
export async function openTaskFor(db: Queryable, accountId: string, kind: PowerKind): Promise<number | null> {
  const { rows } = await db.query<{ number: number }>(
    `select t.number::int as number from core.task_field_work f join core.tasks t on t.id = f.task_id
     where f.account_id = $1 and f.kind = $2 and t.status in ('new', 'assigned', 'in_progress', 'done') limit 1`,
    [accountId, kind],
  );
  return rows[0]?.number ?? null;
}
