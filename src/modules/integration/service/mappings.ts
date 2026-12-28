// Словари ядра для обращений. Меняет человек с правом settings.manage, смотрит — с services.view.
import type { PoolClient } from 'pg';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { classifyByDictionary, lockHousesForRecheck, recheckEmergencyGroups } from '../../tasks/index.ts';
import { lockDispatch } from '../repo/calls.ts';
import { getWorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/mappings.ts';
import { hintsFor, loadRules } from './hints.ts';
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
  await lockDispatch(db, me.orgId);
  const list = await repo.tasksToClassify(db, quietBefore ?? null);
  await lockHousesForRecheck(db, list.map((t) => t.houseId));
  const hints = await hintsFor(db, me.orgId, await loadRules(db), list.map((t) => ({ text: t.text, workTypeId: t.workTypeId })));
  const groups: string[] = [];
  let applied = 0;
  for (const [i, t] of list.entries()) {
    const route = await serviceFor(db, t.connector, t.routedTo, t.houseId, await getWorkType(db, t.workTypeId));
    const r = await classifyByDictionary(db, me.orgId, me.userId, t.taskId, t.workTypeId, route.serviceId,
      { hint: hints[i], quiet: t.quiet, attention: route.attention });
    if (r.applied) applied++;
    if (r.leftGroup) groups.push(r.leftGroup);
  }
  // Тихие вышли из групп «возможной аварии» — оставшимся меньше порога группа больше не нужна.
  await recheckEmergencyGroups(db, groups);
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
