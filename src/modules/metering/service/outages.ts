// Пересчёт событий «прибор молчит» после каждой пачки суток и задача на выезд по устойчивому сбою.
import type { PoolClient } from 'pg';
import { houseAddresses } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { taskFromMeter } from '../../tasks/index.ts';
import { getMeter } from '../repo/meters.ts';
import { openLinkForUpdate } from '../repo/links.ts';
import * as repo from '../repo/outages.ts';
import { getSettings, type MeteringSettings } from '../repo/settings.ts';
import { planOutages } from './plan.ts';

const INPUT: Record<string, string> = { heating: 'отопление', hot_water: 'горячая вода', combined: 'отопление и горячая вода' };

interface Ctx {
  db: PoolClient;
  orgId: string;
  actorId: string | null;
  connector: string;
  settings: MeteringSettings;
}

/** Задача на выезд: только у прибора с привязкой к дому и если задачи не выключены. */
async function taskFor(c: Ctx, outageId: string, meterId: string, startedDay: string, missingDays: number): Promise<string | null> {
  if (c.settings.taskMode === 'off') return null;
  const link = await openLinkForUpdate(c.db, meterId);
  const meter = await getMeter(c.db, meterId);
  if (!link || !meter) return null;
  const address = (await houseAddresses(c.db, [link.houseId])).get(link.houseId) ?? '';
  const model = [meter.modelCode, meter.serial ? `№ ${meter.serial}` : null].filter(Boolean).join(' ');
  return taskFromMeter(c.db, c.orgId, c.actorId, {
    sourceId: `${c.connector}:${outageId}`, receivedAt: new Date().toISOString(), workTypeId: c.settings.workTypeId,
    title: 'Прибор учёта не передаёт данные',
    description: `Нет суточных данных с ${startedDay}, суток подряд: ${missingDays}. Прибор ${model || 'без номера'}, ввод: ${INPUT[link.input]}. `
      + 'Проверить питание, модем и архив прибора на месте.',
    address: { houseId: link.houseId, text: address }, quiet: c.settings.taskMode === 'quiet',
  });
}

async function openSingles(c: Ctx, list: { meterId: string; startedDay: string; missingDays: number }[]): Promise<void> {
  for (const o of list) {
    const id = await repo.insertOutage(c.db, c.orgId, { connector: c.connector, kind: 'single', meters: 1, ...o });
    const taskId = await taskFor(c, id, o.meterId, o.startedDay, o.missingDays);
    if (taskId) await repo.setOutageTask(c.db, id, taskId);
    await record(c.db, { orgId: c.orgId, actorId: c.actorId, action: 'metering.outage_opened', objectType: 'outage', objectId: id,
      details: { meterId: o.meterId, startedDay: o.startedDay, taskId } });
  }
}

async function applyMass(c: Ctx, m: ReturnType<typeof planOutages>['mass']): Promise<void> {
  if (m.open) {
    const id = await repo.insertOutage(c.db, c.orgId, { connector: c.connector, kind: 'mass', meterId: null, ...m.open });
    await record(c.db, { orgId: c.orgId, actorId: c.actorId, action: 'metering.mass_outage_opened', objectType: 'outage', objectId: id,
      details: { meters: m.open.meters, startedDay: m.open.startedDay } });
  }
  if (m.update) await repo.updateOutage(c.db, m.update.id, { meters: m.update.meters, missingDays: m.update.missingDays });
  if (m.close) await repo.closeOutage(c.db, m.close.id, m.close.endedDay);
}

/** Пересчитать события подключения. Повтор той же пачки ничего не добавит: открытое событие одно на прибор. */
export async function recheckOutages(db: PoolClient, orgId: string, actorId: string | null, connector: string): Promise<void> {
  const c: Ctx = { db, orgId, actorId, connector, settings: await getSettings(db) };
  const plan = planOutages(await repo.silenceOf(db, connector), await repo.openOutages(db, connector), c.settings);
  for (const u of plan.update) await repo.updateOutage(db, u.id, { missingDays: u.missingDays });
  for (const x of plan.close) {
    await repo.closeOutage(db, x.id, x.endedDay);
    await record(db, { orgId, actorId, action: 'metering.outage_closed', objectType: 'outage', objectId: x.id, details: { endedDay: x.endedDay } });
  }
  await openSingles(c, plan.open);
  await applyMass(c, plan.mass);
}
