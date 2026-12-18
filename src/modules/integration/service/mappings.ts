// Словари ядра для обращений. Меняет человек с правом settings.manage, смотрит — с services.view.
import type { PoolClient } from 'pg';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { classifyByDictionary } from '../../tasks/index.ts';
import * as repo from '../repo/mappings.ts';
import { hintFor, loadRules } from './hints.ts';
import { serviceFor } from './route.ts';

function noDuplicates(keys: string[]): void {
  const seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k)) throw badRequest(`Код повторяется: ${k.split('\u0000')[1]}`);
    seen.add(k);
  }
}

const dbError = (e: unknown) => Promise.reject(fromDbError(e) ?? e);

export interface ApplyOptions {
  /** Применить словарь к задачам в очереди с нераспознанной темой. */
  apply: boolean;
  /** Обращения раньше этого времени — «тихие» задачи из прошлого: без доставки, подъёма и «возможной аварии». */
  quietBefore?: string;
}

/**
 * Применить словарь к задачам в очереди с нераспознанной темой: служба по правилам распределения,
 * уточнение темы оператора в заголовке. Возвращает, сколько задач получили вид работ.
 */
async function applyToOpen(db: PoolClient, me: Principal, quietBefore?: string): Promise<number> {
  const rules = await loadRules(db);
  let applied = 0;
  for (const t of await repo.tasksToClassify(db, quietBefore ?? null)) {
    const serviceId = await serviceFor(db, t.connector, t.routedTo, t.houseId);
    const extra = { hint: hintFor(rules, t.text, t.workTypeId), quiet: t.quiet };
    if (await classifyByDictionary(db, me.orgId, me.userId, t.taskId, t.workTypeId, serviceId, extra)) applied++;
  }
  return applied;
}

export async function replaceTopics(db: PoolClient, me: Principal, items: repo.TopicCode[], opt: ApplyOptions = { apply: false }) {
  if (opt.quietBefore && !opt.apply) throw badRequest('quietBefore действует только вместе с applyToOpen=true');
  noDuplicates(items.map((i) => `${i.connector}\u0000${i.topicCode.trim().toLowerCase()}`));
  await repo.replaceTopicCodes(db, me.orgId, items).catch(dbError);
  const applied = opt.apply ? await applyToOpen(db, me, opt.quietBefore) : undefined;
  const details = { count: items.length, applied: applied ?? null, quietBefore: opt.quietBefore ?? null };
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
