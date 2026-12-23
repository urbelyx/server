// Факт замещения в журнале (владелец 23.12): заместитель действует под своей учётной записью, а запись журнала
// сама получает номера служб, где право дано замещением. Проверка права отмечает службу, journal.record её читает.
import { AsyncLocalStorage } from 'node:async_hooks';

interface Acting {
  userId: string;
  services: Set<string>;
}

const storage = new AsyncLocalStorage<Acting>();

/** Выполнить запрос сотрудника: у каждого запроса своя отметка. */
export const runAs = <T>(userId: string, fn: () => T): T => storage.run({ userId, services: new Set() }, fn);

/** Право в службе дано замещением. Просмотр не отмечается: он идёт перед любым действием, и своим тоже. */
export function noteDeputy(userId: string, permission: string, serviceId: string): void {
  const acting = storage.getStore();
  if (acting?.userId === userId && !permission.endsWith('.view')) acting.services.add(serviceId);
}

/** Службы, где сотрудник действует в этом запросе как заместитель. */
export function deputyServices(actorId: string | null): string[] {
  const acting = storage.getStore();
  return acting && acting.userId === actorId ? [...acting.services] : [];
}
