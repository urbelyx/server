import type { PoolClient } from 'pg';
import type { SignalKind } from '../settings/index.ts';
import { endSignals, insertSignal, type NewSignal } from './repo/signals.ts';

export { signalsRoutes } from './routes/signals.ts';
export { runForOrg as runSignalsFor, runSignals, sendSignals } from './service/run.ts';

/**
 * Открыть сигнал о деле, которое ведёт другая часть ядра (отчёт, передача, распределение, отключение) — в её же транзакции.
 * Один открытый сигнал на вид и предмет: повторный вызов вернёт тот же номер и никого не оповестит заново.
 * Аварию, просрочку, неизвестную тему и приёмку открывать не нужно: их находит сама проверка по состоянию задач.
 */
export const openSignal = (db: PoolClient, s: NewSignal): Promise<string> => insertSignal(db, s);

/** Дело решено — закрыть. Возвращает, сколько закрыто (0 — открытого не было). */
export const closeSignals = (db: PoolClient, s: { kind: SignalKind; subjectId: string; reason: string }): Promise<number> =>
  endSignals(db, s.kind, s.subjectId, s.reason);
