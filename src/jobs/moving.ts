// Соединяет перевод сотрудника и график: смены прежней службы разбираются в той же транзакции, что и перевод.
import { connectMoving } from '../modules/people/index.ts';
import { endShiftsOf, lockSchedule } from '../modules/services/index.ts';

export function connectShiftMoves(): void {
  connectMoving({ lock: lockSchedule, leave: endShiftsOf });
}
