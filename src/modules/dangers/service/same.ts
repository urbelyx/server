// Одна это опасность или две. Ядро само разные обращения в одну запись не сводит, но если место точно то же, повтор никого не будит.
import { apart, samePlace } from '../../hazard/index.ts';
import type { PlacedDanger } from '../repo/placed.ts';

/** Точно то же: вид, дом и место. Дом и вид без места, а также беда с людьми — не то же самое: вдруг другая квартира или другой человек. */
export const isSame = (a: PlacedDanger, b: PlacedDanger): boolean =>
  a.kind === b.kind && a.kind !== 'requests' && !a.aboutPeople && a.houseId !== null && a.houseId === b.houseId && samePlace(a.where, b.where);

/** Обо всём этом там уже знают. */
export const knownThere = (mine: PlacedDanger[], theirs: PlacedDanger[]): boolean => mine.length > 0 && mine.every((d) => theirs.some((x) => isSame(d, x)));

/**
 * Какая из чужих опасностей может вести и эту (mine — все её обращения): того же вида, лучше в точно том же месте, иначе самая давняя.
 * Словами названы разные места — это другая опасность: сначала их объединяет человек.
 */
export function heirOf(mine: PlacedDanger[], others: PlacedDanger[]): string | null {
  const fits = others.filter((o) => o.kind === mine[0]!.kind
    && mine.every((m) => others.some((x) => x.id === o.id && !apart(m.said, x.said))));
  return (fits.find((o) => mine.some((m) => isSame(m, o))) ?? fits[0])?.id ?? null;
}
