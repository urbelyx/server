// Соединяет отключение сотрудника и раздачу заявок: предложения отзываются в той же транзакции, что и доступ.
import { connectLeaving } from '../modules/people/index.ts';
import { lockDispatch, withdrawFrom } from '../modules/tasks/index.ts';

export function connectOfferWithdrawal(): void {
  connectLeaving({ lock: lockDispatch, withdraw: withdrawFrom });
}
