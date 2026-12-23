import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { checkHours } from './bot-hours.ts';
import { checkRules } from './signal-rules.ts';
import { getOrgSettings, saveOrgSettings, type OrgSettings } from '../repo/settings.ts';

export async function update(db: PoolClient, me: Principal, change: Partial<OrgSettings>): Promise<OrgSettings> {
  if (change.botHours) checkHours(change.botHours);
  if (change.signalRules) checkRules(change.signalRules);
  const next = { ...(await getOrgSettings(db)), ...change };
  await saveOrgSettings(db, me.orgId, next);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'settings.updated', objectType: 'organization', objectId: me.orgId, details: { ...change } });
  return next;
}
