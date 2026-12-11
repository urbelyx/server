// Словари ядра для обращений. Меняет человек с правом settings.manage, смотрит — с services.view.
import type { PoolClient } from 'pg';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { classifyByDictionary } from '../../tasks/index.ts';
import * as repo from '../repo/mappings.ts';

function noDuplicates(keys: string[]): void {
  const seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k)) throw badRequest(`Код повторяется: ${k.split('\u0000')[1]}`);
    seen.add(k);
  }
}

const dbError = (e: unknown) => Promise.reject(fromDbError(e) ?? e);

/** Применить словарь к задачам в очереди с нераспознанной темой. Возвращает, сколько задач получили вид работ. */
async function applyToOpen(db: PoolClient, me: Principal): Promise<number> {
  let applied = 0;
  for (const t of await repo.tasksToClassify(db)) {
    if (await classifyByDictionary(db, me.orgId, me.userId, t.taskId, t.workTypeId, t.serviceId)) applied++;
  }
  return applied;
}

export async function replaceTopics(db: PoolClient, me: Principal, items: repo.TopicCode[], apply = false) {
  noDuplicates(items.map((i) => `${i.connector}\u0000${i.topicCode.trim().toLowerCase()}`));
  await repo.replaceTopicCodes(db, me.orgId, items).catch(dbError);
  const applied = apply ? await applyToOpen(db, me) : undefined;
  const details = { count: items.length, applied: applied ?? null };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'integration.topic_codes', objectType: 'dictionary', objectId: null, details });
  return { items: await repo.listTopicCodes(db), ...(applied === undefined ? {} : { applied }) };
}

export async function replaceRoutes(db: PoolClient, me: Principal, items: repo.RouteCode[]) {
  noDuplicates(items.map((i) => `${i.connector}\u0000${i.routedTo}`));
  await repo.replaceRouteCodes(db, me.orgId, items).catch(dbError);
  const details = { count: items.length };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'integration.route_codes', objectType: 'dictionary', objectId: null, details });
  return { items: await repo.listRouteCodes(db) };
}
