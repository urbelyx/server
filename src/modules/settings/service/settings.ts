import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { checkHours } from './bot-hours.ts';
import { checkRules } from './signal-rules.ts';
import { getOrgSettings, lockOrgSettings, saveOrgSettings, type OrgSettings } from '../repo/settings.ts';

type OffersOff = (db: PoolClient, me: Principal) => Promise<void>;
let offersOff: OffersOff | null = null;
/** Что сделать в той же транзакции, когда раздачу заявок предложениями выключают. */
export function connectOffersOff(fn: OffersOff): void {
  offersOff = fn;
}

export async function update(db: PoolClient, me: Principal, change: Partial<OrgSettings>): Promise<OrgSettings> {
  if (change.botHours) checkHours(change.botHours);
  if (change.signalRules) {
    // Прежняя панель нового вида сигнала ещё не знает: его порядок остаётся, каким был.
    change = { ...change, signalRules: { ...(await getOrgSettings(db)).signalRules, ...change.signalRules } };
    checkRules(change.signalRules!);
  }
  // Строка сохраняется целиком: без блокировки одновременная правка другой настройки вернула бы прежнее значение этой.
  await lockOrgSettings(db);
  const next = { ...(await getOrgSettings(db)), ...change };
  await saveOrgSettings(db, me.orgId, next);
  if (change.taskOffers === false) await offersOff?.(db, me);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'settings.updated', objectType: 'organization', objectId: me.orgId, details: { ...change } });
  return next;
}
