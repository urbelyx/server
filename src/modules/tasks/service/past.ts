const DAY = 24 * 60 * 60_000;

/** Обращениям больше суток: сами по себе, переехав в другой дом, они «возможной аварией сейчас» не становятся. */
export const isPast = (receivedAt: string): boolean => Date.now() - Date.parse(receivedAt) >= DAY;
