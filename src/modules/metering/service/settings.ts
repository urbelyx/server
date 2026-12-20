// Настройки учёта по приборам: порог молчания, доля общего сбоя, режим задач, вид работ.
import type { PoolClient } from 'pg';
import { fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getSettings, saveSettings, type MeteringSettings } from '../repo/settings.ts';

export async function updateSettings(db: PoolClient, me: Principal, patch: Partial<MeteringSettings>): Promise<MeteringSettings> {
  const next = { ...(await getSettings(db)), ...patch };
  await saveSettings(db, me.orgId, next).catch((e) => Promise.reject(fromDbError(e) ?? e));
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'metering.settings_changed', objectType: 'org', objectId: me.orgId,
    details: { ...next } });
  return next;
}
