// Приём от подключения учёта по приборам: приборы и суточные записи. Пачка — одна транзакция.
import type { PoolClient } from 'pg';
import { HttpError, badRequest } from '../../../http/errors.ts';
import { eachItem, fullMark, saveStream, type BatchMeta, type BatchResult } from '../../integration/index.ts';
import { upsertDay } from '../repo/days.ts';
import { deactivateMissing, markChecked, meterIdsByExternal, upsertMeter, type MeterIn } from '../repo/meters.ts';
import { recheckOutages } from './outages.ts';

type Batch = BatchMeta & { items: unknown[] };
type Checked = { meterExternalId: string; from: string; to: string };

interface MeterDay {
  meterExternalId: string;
  day: string;
  system: number;
  complete: boolean;
  common: Record<string, unknown>;
  raw: Record<string, unknown>;
}

const MAX_WINDOW_DAYS = 400;

export async function pushMeters(db: PoolClient, orgId: string, batch: Batch): Promise<BatchResult> {
  const mark = batch.full ? fullMark(batch) : null;
  const result = await eachItem<MeterIn>(db, batch.items, 'Meter', (m) => m.externalId, (m) =>
    upsertMeter(db, orgId, batch.connector, m, batch.readAt, mark));
  if (batch.full && batch.fullEnd) result.deactivated = await deactivateMissing(db, batch.connector, mark!);
  await saveStream(db, { orgId, connector: batch.connector, stream: 'meters', cursor: batch.cursor ?? null, readAt: batch.readAt, full: Boolean(batch.full) });
  return result;
}

const unknownMeter = () => new HttpError(400, 'unknown_meter', 'Прибор не пришёл в потоке приборов');

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Отметить перечитанные окна. Неизвестный прибор или неверное окно — отказ всей пачке: иначе пропуски посчитаются неверно. */
async function applyChecked(db: PoolClient, connector: string, checked: Checked[]): Promise<void> {
  const ids = await meterIdsByExternal(db, connector, checked.map((c) => c.meterExternalId));
  for (const c of checked) {
    const span = daysBetween(c.from, c.to);
    if (span < 0 || span > MAX_WINDOW_DAYS) throw badRequest('Окно checked: from не позже to и не больше 400 суток');
    const id = ids.get(c.meterExternalId);
    if (!id) throw unknownMeter();
    await markChecked(db, id, c.from, c.to);
  }
}

/** Сутки неизвестного прибора — в rejected (`unknown_meter`). После пачки — пересчёт событий «прибор молчит». */
export async function pushMeterDays(
  db: PoolClient, orgId: string, actorId: string, batch: Batch & { checked?: Checked[] },
): Promise<BatchResult> {
  const exts = batch.items.map((i) => (i as { meterExternalId?: unknown })?.meterExternalId).filter((x): x is string => typeof x === 'string');
  const ids = await meterIdsByExternal(db, batch.connector, [...new Set(exts)]);
  const result = await eachItem<MeterDay>(db, batch.items, 'MeterDay', (d) => `${d.meterExternalId}:${d.day}:${d.system}`, async (d) => {
    const id = ids.get(d.meterExternalId);
    if (!id) throw unknownMeter();
    return upsertDay(db, orgId, id, d);
  });
  await applyChecked(db, batch.connector, batch.checked ?? []);
  await recheckOutages(db, orgId, actorId, batch.connector);
  await saveStream(db, { orgId, connector: batch.connector, stream: 'meter_days', cursor: batch.cursor ?? null, readAt: batch.readAt, full: false });
  return result;
}
