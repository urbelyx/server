// Расшифровка ручной темы оператора в короткое уточнение к заголовку задачи. Текст оператора не меняется.
// Сами образцы выполняются только в отдельном потоке с ограничением времени (hint-worker.ts).
import type { PoolClient } from 'pg';
import type { Queryable } from '../../../db/pool.ts';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/hints.ts';
import { HintTimeout, probeRules, runHints, type HintItem, type HintRule } from './hint-worker.ts';
import { unsafePattern } from './pattern-safety.ts';

/** Проверить образцы до сохранения: запись без опасных конструкций, движок принимает, на «злых» текстах быстро. */
export async function validateRules(items: repo.TopicHint[]): Promise<void> {
  items.forEach((h, i) => {
    const unsafe = unsafePattern(h.pattern);
    if (unsafe) throw badRequest(`Правило ${i + 1}: ${unsafe}`);
    try {
      new RegExp(h.pattern, 'iu');
    } catch {
      throw badRequest(`Правило ${i + 1}: образец записан с ошибкой`);
    }
  });
  if (!(await probeRules(toRules(items)))) throw badRequest('Образцы работают слишком медленно — упростите их');
}

const toRules = (items: repo.TopicHint[]): HintRule[] =>
  items.map((h) => ({ pattern: h.pattern, label: h.label, workTypeId: h.workTypeId ?? null }));

export async function loadRules(db: Queryable): Promise<HintRule[]> {
  return toRules(await repo.listTopicHints(db));
}

/** Уточнения для пачки; образцы не уложились во время — без уточнений, запись в журнал. */
export async function hintsFor(db: PoolClient, orgId: string, rules: HintRule[], items: HintItem[]): Promise<(string | null)[]> {
  try {
    return await runHints(rules, items);
  } catch (e) {
    if (!(e instanceof HintTimeout)) throw e;
    await record(db, { orgId, actorId: null, action: 'integration.topic_hints_timeout', objectType: 'dictionary', objectId: null, details: { items: items.length } });
    return items.map(() => null);
  }
}

export async function replaceHints(db: PoolClient, me: Principal, items: repo.TopicHint[]) {
  await validateRules(items);
  await repo.replaceTopicHints(db, me.orgId, items).catch((e) => Promise.reject(fromDbError(e) ?? e));
  const details = { count: items.length };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'integration.topic_hints', objectType: 'dictionary', objectId: null, details });
  return { items: await repo.listTopicHints(db) };
}

export async function checkHints(db: Queryable, items: { text: string; workTypeId?: string | null }[]) {
  try {
    const labels = await runHints(await loadRules(db), items.map((i) => ({ text: i.text, workTypeId: i.workTypeId ?? null })));
    return { items: labels.map((label) => ({ label })) };
  } catch (e) {
    if (e instanceof HintTimeout) throw badRequest('Образцы не уложились во время — проверьте правила');
    throw e;
  }
}
