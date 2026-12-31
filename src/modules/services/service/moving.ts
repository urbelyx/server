// Перевод сотрудника: что делать с его сменами в службах, из которых он уходит. Подключает src/jobs/moving.ts.
import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import { conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as repo from '../repo/duty.ts';

export interface Move {
  orgId: string;
  actorId: string;
  personId: string;
  /** Службы, из которых человек уходит. */
  left: string[];
  /** Человек, который оформляет перевод, подтвердил: будущие смены там убрать. */
  removeShifts: boolean;
}

/** Отработанное остаётся всегда. Впереди есть смены, а их убрать не просили — отказ: молча график не меняем. */
export async function endShiftsOf(db: PoolClient, m: Move): Promise<void> {
  const now = await dbNow(db);
  const ahead = await repo.countAhead(db, m.personId, m.left, now);
  if (!ahead) return;
  if (!m.removeShifts) {
    throw conflict(`В службе, из которой его убирают, у сотрудника впереди смены: ${ahead}. Подтвердите, что их нужно убрать`, 'shifts_ahead');
  }
  const done = await repo.endAhead(db, m.personId, m.left, now);
  await record(db, { orgId: m.orgId, actorId: m.actorId, action: 'duty.moved_away', objectType: 'person', objectId: m.personId, details: { serviceIds: m.left, ...done } });
}
