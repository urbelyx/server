import type { Queryable } from '../../../db/pool.ts';
import { addUnlinked, refreshFromPrimary } from '../repo/registry.ts';

/**
 * После приёма пачки домов внешней системы: новые внешние номера получают дом Urbelyx,
 * у связанных обновляются данные (только если связь главная). Дома не удаляются и не склеиваются.
 */
export async function syncHousesFrom(db: Queryable, orgId: string, connector: string) {
  const created = await addUnlinked(db, orgId, connector);
  const updated = await refreshFromPrimary(db, orgId, connector);
  return { created, updated };
}
