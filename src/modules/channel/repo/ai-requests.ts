// Очередь запросов к помощнику (channel.ai_requests). Текст в очереди уже обезличен.
import type { Queryable } from '../../../db/pool.ts';

export interface AiRequestRow {
  id: string;
  dialogId: string;
  batch: number;
  text: string;
  status: 'waiting' | 'taken' | 'answered' | 'failed' | 'late' | 'stale';
  deadlineAt: Date;
  result: unknown;
}

const COLS = `id, dialog_id as "dialogId", batch, text, status, deadline_at as "deadlineAt", result`;

/** Новый запрос; прежние незакрытые запросы этого диалога устаревают. */
export async function insertRequest(db: Queryable, r: { orgId: string; dialogId: string; batch: number; text: string; waitMs: number }): Promise<string> {
  await db.query(`update channel.ai_requests set status = 'stale' where dialog_id = $1 and status in ('waiting', 'taken')`, [r.dialogId]);
  const { rows } = await db.query<{ id: string }>(
    `insert into channel.ai_requests (org_id, dialog_id, batch, text, deadline_at)
     values ($1, $2, $3, $4, clock_timestamp() + make_interval(secs => $5::float / 1000)) returning id`,
    [r.orgId, r.dialogId, r.batch, r.text, r.waitMs]);
  return rows[0]!.id;
}

export async function getRequest(db: Queryable, id: string): Promise<AiRequestRow | null> {
  const { rows } = await db.query<AiRequestRow>(`select ${COLS} from channel.ai_requests where id = $1`, [id]);
  return rows[0] ?? null;
}

/** Помощник молчит: есть запрос, который никто не забрал дольше silentMs. Тогда новые запросы не ставим. */
export async function assistantSilent(db: Queryable, silentMs: number): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from channel.ai_requests where status in ('waiting', 'late') and taken_at is null
       and created_at > clock_timestamp() - interval '10 minutes'
       and created_at < clock_timestamp() - make_interval(secs => $1::float / 1000) limit 1`, [silentMs]);
  return (rowCount ?? 0) > 0;
}

/**
 * Помощник тормозит: последние `count` завершённых запросов за 15 минут — все без ответа вовремя (опоздал, сбой,
 * срок прошёл). «Не тот ярлык» — ответ был, его не считаем. Устаревшие (житель дописал) не считаются вовсе.
 */
export async function assistantSlow(db: Queryable, count: number): Promise<boolean> {
  const { rows } = await db.query<{ bad: boolean }>(
    `select (status = 'late' or (status = 'failed' and error is distinct from 'bad_label')
             or (status in ('waiting', 'taken') and deadline_at < clock_timestamp())) as bad
       from channel.ai_requests
      where created_at > clock_timestamp() - interval '15 minutes'
        and (status in ('answered', 'failed', 'late') or deadline_at < clock_timestamp())
      order by created_at desc limit $1`, [count]);
  return rows.length === count && rows.every((r) => r.bad);
}

/** Был ли запрос за последние ms (пробный запрос, пока помощник тормозит, — не чаще раза в это время). */
export async function requestedWithin(db: Queryable, ms: number): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from channel.ai_requests where created_at > clock_timestamp() - make_interval(secs => $1::float / 1000) limit 1`, [ms]);
  return (rowCount ?? 0) > 0;
}

/** Сколько раз за последние сутки слова этого разговора отдавали помощнику. */
export async function askedLastDay(db: Queryable, dialogId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from channel.ai_requests where dialog_id = $1 and created_at > clock_timestamp() - interval '24 hours'`, [dialogId]);
  return rows[0]!.n;
}

/** Выдать помощнику ждущие запросы (каждый один раз). Просроченные помечаются «опоздал». */
export async function takeWaiting(db: Queryable, limit: number): Promise<AiRequestRow[]> {
  await db.query(`update channel.ai_requests set status = 'late' where status = 'waiting' and deadline_at < clock_timestamp()`);
  const { rows } = await db.query<AiRequestRow>(
    `update channel.ai_requests set status = 'taken', taken_at = clock_timestamp()
     where id in (select id from channel.ai_requests where status = 'waiting' order by created_at limit $1 for update skip locked)
     returning ${COLS}`, [limit]);
  return rows;
}

export interface AnswerRow {
  ok: boolean;
  result: unknown;
  error: string | null;
  model: string | null;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** Записать ответ (один раз). Вернёт запрос с новым состоянием: answered — успел, failed — сбой, late/stale — не нужен. */
export async function saveAnswer(db: Queryable, id: string, a: AnswerRow): Promise<AiRequestRow | null> {
  const { rows } = await db.query<AiRequestRow>(
    `update channel.ai_requests set
       status = case when status <> 'taken' then status when deadline_at < clock_timestamp() then 'late'
                     when $2 then 'answered' else 'failed' end,
       answered_at = clock_timestamp(), result = $3, error = $4, model = $5, latency_ms = $6, input_tokens = $7, output_tokens = $8
     where id = $1 and answered_at is null
     returning ${COLS}`,
    [id, a.ok, a.result === undefined ? null : JSON.stringify(a.result), a.error, a.model, a.latencyMs, a.inputTokens, a.outputTokens]);
  return rows[0] ?? null;
}

export async function requestExists(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from channel.ai_requests where id = $1`, [id]);
  return (rowCount ?? 0) > 0;
}

/** Разобрать диалог сразу (ответ помощника пришёл раньше срока): ядро возьмёт его на ближайшем шаге очереди бота. */
export async function wakeDialog(db: Queryable, dialogId: string): Promise<void> {
  await db.query(`update channel.dialogs set process_after = clock_timestamp() where id = $1 and process_after is not null`, [dialogId]);
}

/** Отложить разбор диалога до срока ответа помощника. */
export async function deferDialog(db: Queryable, dialogId: string, state: unknown, untilMs: number): Promise<void> {
  await db.query(
    `update channel.dialogs set state = $2, process_after = clock_timestamp() + make_interval(secs => $3::float / 1000), updated_at = now() where id = $1`,
    [dialogId, state, untilMs]);
}
