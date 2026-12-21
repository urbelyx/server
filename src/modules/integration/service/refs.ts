// Приём справочников: ЖЭУ, дома, лицевые счета, приборы учёта (полные списки).
import type { PoolClient } from 'pg';
import { houseTokens, normalizeAddress, syncHousesFrom } from '../../houses/index.ts';
import { deactivateMissing, upsertRef, type RefTable } from '../repo/refs.ts';
import { saveStream } from '../repo/state.ts';
import { eachItem, fullMark, type BatchMeta, type BatchResult } from './batch.ts';

type Item = { externalId: string } & Record<string, unknown>;

const nul = (v: unknown) => v ?? null;
const address = (i: Item) => i.address as { text: string; street?: string | null; number?: string | null };

/** Значения полей записи в порядке столбцов таблицы (repo REF_COLUMNS). */
const VALUES: Record<RefTable, (i: Item) => unknown[]> = {
  units: (i) => [i.name, i.active],
  houses: (i) => [
    nul(i.unitExternalId), i.address, nul(i.fiasId), nul(i.floors), nul(i.entrances), nul(i.builtYear), i.active,
    normalizeAddress(address(i).text), houseTokens(address(i)),
  ],
  accounts: (i) => [
    i.number, i.houseExternalId, nul(i.premise), nul(i.entrance), nul(i.floor), nul(i.openedOn), nul(i.closedOn), i.active,
  ],
  meters: (i) => [
    i.accountExternalId, i.service, nul(i.serialNumber), nul(i.digits), nul(i.installedOn), nul(i.verifiedOn),
    nul(i.nextVerificationOn), nul(i.tariffs), i.active,
  ],
};

const SCHEMA: Record<RefTable, string> = { units: 'Unit', houses: 'House', accounts: 'Account', meters: 'Meter' };

/**
 * Принять пачку справочника. Ссылки на записи других потоков (дом → ЖЭУ, счёт → дом) хранятся ключами
 * внешней системы и не проверяются: запись, на которую ссылаются, может прийти позже.
 */
export async function pushRefs(
  db: PoolClient,
  orgId: string,
  table: RefTable,
  batch: BatchMeta & { items: unknown[] },
): Promise<BatchResult> {
  const mark = batch.full ? fullMark(batch) : null;
  const result = await eachItem<Item>(db, batch.items, SCHEMA[table], (i) => i.externalId, (item) =>
    upsertRef(db, table, { orgId, connector: batch.connector, externalId: item.externalId }, VALUES[table](item), {
      readAt: batch.readAt,
      fullMark: mark,
    }),
  );
  const fullDone = Boolean(batch.full && batch.fullEnd);
  if (fullDone) {
    result.deactivated = await deactivateMissing(db, table, { orgId, connector: batch.connector, mark: mark!, readAt: batch.readAt });
  }
  // Дома копии → реестр домов Urbelyx (новые получают свой дом, у связанных обновляются данные).
  if (table === 'houses') await syncHousesFrom(db, orgId, batch.connector);
  await saveStream(db, { orgId, connector: batch.connector, stream: table, cursor: batch.cursor ?? null, readAt: batch.readAt, full: fullDone });
  return result;
}
