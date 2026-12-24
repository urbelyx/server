const DAY = 24 * 60 * 60_000;

/** Обращение пришло из внешней системы с опозданием больше суток: аварией «сейчас» не считается, остаётся только пометка. */
export const isPast = (receivedAt: string): boolean => Date.now() - Date.parse(receivedAt) >= DAY;
