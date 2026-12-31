// Расход ИИ: обращения (channel.ai_calls) и настройки расхода (channel.ai_budget).
import type { Queryable } from '../../../db/pool.ts';

export interface Budget {
  dailyTokens: number;
  tokenRate: number;
  warnPercent: number;
  balanceTokens: number | null;
  balanceAt: Date | null;
  serviceTokens: number | null;
  serviceAt: Date | null;
}

/** Строки нет — как у новой строки в базе (0054). Предел — прежний, из старой системы. */
const DEFAULTS: Budget = { dailyTokens: 200_000, tokenRate: 0.3, warnPercent: 20, balanceTokens: null, balanceAt: null, serviceTokens: null, serviceAt: null };

export async function getBudget(db: Queryable): Promise<Budget> {
  const { rows } = await db.query<Budget>(
    `select daily_tokens as "dailyTokens", token_rate as "tokenRate", warn_percent as "warnPercent", balance_tokens as "balanceTokens", balance_at as "balanceAt",
       case when service_at > now() - interval '1 day' then service_tokens::float8 end as "serviceTokens",
       case when service_at > now() - interval '1 day' then service_at end as "serviceAt"
     from channel.ai_budget`);
  return rows[0] ?? DEFAULTS;
}

export interface BudgetChange {
  dailyTokens?: number;
  tokenRate?: number;
  warnPercent?: number;
  balanceTokens?: number | null;
}

/** Меняются только присланные поля; остаток запоминается вместе со временем базы: от него считается расход. */
export async function changeBudget(db: Queryable, orgId: string, c: BudgetChange): Promise<void> {
  await db.query('insert into channel.ai_budget (org_id) values ($1) on conflict do nothing', [orgId]);
  await db.query(
    `update channel.ai_budget set daily_tokens = coalesce($2, daily_tokens), token_rate = coalesce($3, token_rate), warn_percent = coalesce($4, warn_percent),
       balance_tokens = case when $5 then $6::int else balance_tokens end,
       balance_at = case when not $5 then balance_at when $6::int is not null then clock_timestamp() end, updated_at = now()
     where org_id = $1`,
    [orgId, c.dailyTokens ?? null, c.tokenRate ?? null, c.warnPercent ?? null, c.balanceTokens !== undefined, c.balanceTokens ?? null]);
}

/** Остаток по ответу сервиса; время — базы. */
export async function setServiceBalance(db: Queryable, orgId: string, tokens: number): Promise<void> {
  await db.query(
    `insert into channel.ai_budget (org_id, service_tokens, service_at) values ($1, $2, clock_timestamp())
     on conflict (org_id) do update set service_tokens = excluded.service_tokens, service_at = excluded.service_at`, [orgId, tokens]);
}

export interface Call {
  purpose: 'resident' | 'house' | 'task';
  error?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

export async function addCall(db: Queryable, orgId: string, c: Call): Promise<void> {
  await db.query('insert into channel.ai_calls (org_id, purpose, error, input_tokens, output_tokens) values ($1, $2, $3, $4, $5)',
    [orgId, c.purpose, c.error ?? null, c.inputTokens ?? 0, c.outputTokens ?? 0]);
}

const SUM = `coalesce(sum(input_tokens::bigint + output_tokens), 0)::float8`;

/** Токены модели с начала суток по времени организации. */
export async function spentToday(db: Queryable, timeZone: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select ${SUM} as n from channel.ai_calls where at >= date_trunc('day', now() at time zone $1) at time zone $1`, [timeZone]);
  return rows[0]!.n;
}

/** Токены модели с указанного времени и в среднем за день: за 7 дней, а если учёт моложе — за столько, сколько он ведётся (не меньше дня). */
export async function spentSince(db: Queryable, since: Date | null): Promise<{ total: number; perDay: number }> {
  const { rows } = await db.query<{ total: number; perDay: number }>(
    `select (select ${SUM} from channel.ai_calls where at >= $1) as total,
       (select ${SUM} / greatest(1, least(7, extract(epoch from now() - (select min(at) from channel.ai_calls)) / 86400))::float8
          from channel.ai_calls where at > now() - interval '7 days') as "perDay"`, [since]);
  return { total: rows[0]!.total, perDay: rows[0]!.perDay ?? 0 };
}
