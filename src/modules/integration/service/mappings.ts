// Словари ядра для обращений. Меняет человек с правом settings.manage, смотрит — с services.view.
import type { PoolClient } from 'pg';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/mappings.ts';

function noDuplicates(keys: string[]): void {
  const seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k)) throw badRequest(`Код повторяется: ${k.split('\u0000')[1]}`);
    seen.add(k);
  }
}

const dbError = (e: unknown) => Promise.reject(fromDbError(e) ?? e);

export async function replaceTopics(db: PoolClient, me: Principal, items: repo.TopicCode[]) {
  noDuplicates(items.map((i) => `${i.connector}\u0000${i.topicCode.trim().toLowerCase()}`));
  await repo.replaceTopicCodes(db, me.orgId, items).catch(dbError);
  const details = { count: items.length };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'integration.topic_codes', objectType: 'dictionary', objectId: null, details });
  return { items: await repo.listTopicCodes(db) };
}

export async function replaceRoutes(db: PoolClient, me: Principal, items: repo.RouteCode[]) {
  noDuplicates(items.map((i) => `${i.connector}\u0000${i.routedTo}`));
  await repo.replaceRouteCodes(db, me.orgId, items).catch(dbError);
  const details = { count: items.length };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'integration.route_codes', objectType: 'dictionary', objectId: null, details });
  return { items: await repo.listRouteCodes(db) };
}
