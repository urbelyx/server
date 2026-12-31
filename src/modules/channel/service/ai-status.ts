// Отвечает ли ИИ-сервис: строка администратору в настройках. Когда ИИ встал, бот молча отвечает по правилам, и без этой строки
// об остановке узнавали случайно (31.12: кончился лимит). Сервис отдельно не опрашиваем: судим по последним обращениям.
import type { PoolClient } from 'pg';
import { getOrgSettings } from '../../settings/index.ts';
import { lastTries, type TryProblem } from '../repo/ai-tries.ts';

export interface AiStatus {
  state: 'off' | 'unknown' | 'ok' | 'failing';
  reason: TryProblem;
  since: Date | null;
  lastTriedAt: Date | null;
}

/** Один сбой связи — ещё не остановка; столько подряд — остановка. */
const IN_A_ROW = 3;
/** Такой отказ сам не пройдёт: хватает одного. */
const SURE = new Set<TryProblem>(['quota', 'auth', 'refused']);

export async function aiStatus(db: PoolClient): Promise<AiStatus> {
  const s = await getOrgSettings(db);
  if (!s.residentAi && !s.houseChats) return { state: 'off', reason: null, since: null, lastTriedAt: null };
  const { last, lastAt, failingSince } = await lastTries(db, IN_A_ROW);
  if (last.length === 0) return { state: 'unknown', reason: null, since: null, lastTriedAt: null };
  const reason = last[0]!;
  const failing = SURE.has(reason) || (last.length === IN_A_ROW && last.every((p) => p !== null));
  return failing ? { state: 'failing', reason, since: failingSince, lastTriedAt: lastAt } : { state: 'ok', reason: null, since: null, lastTriedAt: lastAt };
}
