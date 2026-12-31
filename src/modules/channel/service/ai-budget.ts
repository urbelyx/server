// Расход ИИ (просьба владельца 31.12: контроль расхода и предупреждение заранее). Всё, что видит человек, — в токенах ключа,
// как в кабинете сервиса: токены модели × tokenRate. Остаток отдаёт сам сервис (помощник спрашивает),
// но у ключа может быть свой, меньший лимит: 31.12 отказ был именно по ключу. Поэтому рядом — остаток, вписанный администратором; верим меньшему.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import * as repo from '../repo/ai-budget.ts';

export interface Spend extends repo.Budget {
  todayTokens: number;
  limited: boolean;
  leftTokens: number | null;
  daysLeft: number | null;
  low: boolean;
}

/** Меньше стольких дней при нынешнем расходе — предупреждаем, даже если процентов ещё много. */
const DAYS_LOW = 3;

const today = async (db: PoolClient) => repo.spentToday(db, (await getOrgSettings(db)).botHours.timezone);

/** Подсказки диспетчеру останавливаются на половине предела: остальное — словам жителей. О половине узнаёт администратор: обычный день до неё не доходит. */
export const HINTS_SHARE = 0.5;

/** Можно ли сегодня ещё звать ИИ. Нельзя — бот отвечает по правилам, домовые чаты разбирают правила, подсказок нет. */
export async function mayAsk(db: PoolClient, share = 1): Promise<boolean> {
  const b = await repo.getBudget(db);
  return (await today(db)) * b.tokenRate < b.dailyTokens * share;
}

export async function spend(db: PoolClient): Promise<Spend> {
  const b = await repo.getBudget(db);
  const todayTokens = Math.round((await today(db)) * b.tokenRate);
  const own = { ...b, todayTokens, limited: todayTokens >= b.dailyTokens, leftTokens: null, daysLeft: null, low: false };
  if (b.balanceTokens === null && b.serviceTokens === null) return own;
  const { total, perDay } = await repo.spentSince(db, b.balanceAt);
  const written = b.balanceTokens === null ? null : Math.max(0, Math.round(b.balanceTokens - total * b.tokenRate));
  const leftTokens = Math.min(written ?? Infinity, b.serviceTokens ?? Infinity);
  const daysLeft = perDay > 0 ? Math.floor(leftTokens / (perDay * b.tokenRate)) : null;
  const low = (written !== null && written <= (b.balanceTokens! * b.warnPercent) / 100)
    || (b.serviceTokens !== null && b.serviceTokens < DAYS_LOW * b.dailyTokens) || (daysLeft !== null && daysLeft < DAYS_LOW);
  return { ...own, leftTokens, daysLeft, low };
}

export async function changeBudget(db: PoolClient, me: Principal, change: repo.BudgetChange): Promise<void> {
  await repo.changeBudget(db, me.orgId, change);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'ai.budget_changed', objectType: 'organization', objectId: me.orgId, details: { ...change } });
}
