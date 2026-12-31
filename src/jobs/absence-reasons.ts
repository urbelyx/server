// Соединяет журнал и службы: причину отсутствия в журнале видят те же, кто видит её в календаре.
import { connectAbsenceReasons } from '../modules/journal/index.ts';
import { reasonSeenFor } from '../modules/services/index.ts';

export function connectReasons(): void {
  connectAbsenceReasons(reasonSeenFor);
}
