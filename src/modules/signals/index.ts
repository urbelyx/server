import type { PoolClient } from 'pg';
import type { SignalKind } from '../settings/index.ts';
import { continueEmergency } from './repo/groups.ts';
import { endSignals, insertSignal, type NewSignal } from './repo/signals.ts';

export { signalsRoutes } from './routes/signals.ts';
export { localTime } from './service/clock.ts';
export { onHold } from './repo/sweep.ts';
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

/** Заявки с живыми авариями вошли в группу обращений дома или группу распустили: тревога продолжается, а не начинается заново. */
export const moveEmergency = (db: PoolClient, from: string[], to: string): Promise<void> => continueEmergency(db, from, to);
