// Прежние виды опасности. Их знают пометка на заявке (core.tasks.hazard) и записи журнала, а по ним работает предыдущая версия
// ядра, если вернуться на неё. Полный вид — в записи самой опасности.
import { HAZARD_ORDER, type HazardKind } from '../../hazard/index.ts';

const FORMER = ['gas', 'carbon_monoxide', 'trapped', 'medical', 'fire', 'electric_water', 'burst', 'explosion', 'lift_trapped', 'reported'] as const;
export type FormerKind = (typeof FORMER)[number];

const isFormer = (k: HazardKind): k is FormerKind => (FORMER as readonly string[]).includes(k);

/** Вида, которого прежняя версия не знает, для неё нет: она увидит «житель сообщил об опасности» и всё равно позовёт людей. */
export const formerKind = (kind: HazardKind): FormerKind => (isFormer(kind) ? kind : 'reported');

/** От самой страшной, без повторов. */
export function formerKinds(kinds: HazardKind[]): FormerKind[] {
  const list = HAZARD_ORDER.filter((k) => kinds.includes(k)).map(formerKind);
  return FORMER.filter((k) => list.includes(k));
}

/** Самая страшная из незаконченных — для пометки на заявке; null — ничего не осталось. */
export function markOf(kinds: HazardKind[]): FormerKind | null {
  const worst = HAZARD_ORDER.find((k) => kinds.includes(k));
  return worst ? formerKind(worst) : null;
}
