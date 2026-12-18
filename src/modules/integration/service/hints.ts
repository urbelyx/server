// Расшифровка ручной темы оператора в короткое уточнение к заголовку задачи. Текст оператора не меняется.
import type { PoolClient } from 'pg';
import type { Queryable } from '../../../db/pool.ts';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/hints.ts';
import { unsafePattern } from './pattern-safety.ts';

/** Сколько знаков текста смотрим: тема оператора короткая, длинный текст не нужен и замедляет образцы. */
const TEXT_LIMIT = 300;

export interface Rule {
  re: RegExp;
  label: string;
  workTypeId: string | null;
}

/** Текст к сравнению: строчные, «ё» = «е», пробелы схлопнуты, без точки и знаков в конце. */
export function normalizeHintText(text: string): string {
  return text.slice(0, TEXT_LIMIT).toLocaleLowerCase('ru-RU').replaceAll('ё', 'е').replace(/\s+/gu, ' ')
    .trim().replace(/[.!?,;]+$/u, '').trim();
}

/** Образец без учёта регистра, «ё» = «е» — как и текст. */
export function compile(items: repo.TopicHint[]): Rule[] {
  return items.map((h, i) => {
    const unsafe = unsafePattern(h.pattern);
    if (unsafe) throw badRequest(`Правило ${i + 1}: ${unsafe}`);
    try {
      const re = new RegExp(h.pattern.replaceAll('ё', 'е').replaceAll('Ё', 'Е'), 'iu');
      return { re, label: h.label, workTypeId: h.workTypeId ?? null };
    } catch {
      throw badRequest(`Правило ${i + 1}: образец записан с ошибкой`);
    }
  });
}

/**
 * Первое подходящее правило. Если оно относится к другому виду работ, чем вид работ обращения, —
 * неоднозначно, уточнения нет. Вид работ обращения неизвестен — годятся только правила без вида работ.
 */
export function hintFor(rules: Rule[], text: string | null | undefined, workTypeId: string | null): string | null {
  if (!text) return null;
  const t = normalizeHintText(text);
  const first = rules.find((r) => r.re.test(t));
  if (!first) return null;
  return first.workTypeId === null || first.workTypeId === workTypeId ? first.label : null;
}

export async function loadRules(db: Queryable): Promise<Rule[]> {
  return compile(await repo.listTopicHints(db));
}

export async function replaceHints(db: PoolClient, me: Principal, items: repo.TopicHint[]) {
  compile(items);
  await repo.replaceTopicHints(db, me.orgId, items).catch((e) => Promise.reject(fromDbError(e) ?? e));
  const details = { count: items.length };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'integration.topic_hints', objectType: 'dictionary', objectId: null, details });
  return { items: await repo.listTopicHints(db) };
}

export async function checkHints(db: Queryable, items: { text: string; workTypeId?: string | null }[]) {
  const rules = await loadRules(db);
  return { items: items.map((i) => ({ label: hintFor(rules, i.text, i.workTypeId ?? null) })) };
}
