// Места отключения без базы: весь дом, подъезд, стояк. Пересечение (повтор записи) и действие на адрес жителя.
export type Part = 'house' | 'entrance' | 'riser';

export interface PlaceInput {
  houseId: string;
  entrances?: string[];
  risers?: string[];
}

export interface Unit {
  houseId: string;
  part: Part;
  name: string | null;
}

export interface PlaceState extends Unit {
  confirmedAt: string | Date | null;
  restoredAt: string | Date | null;
}

const clean = (s: string) => s.trim().replace(/\s+/g, ' ');
/** «Подъезд 2» и «2» — один подъезд. */
const entranceName = (s: string) => clean(s).replace(/^(?:подъезд|под\.?|п\.)\s*(?:№\s*)?/iu, '');
const same = (a: string | null, b: string | null) => (a ?? '').toLocaleLowerCase('ru-RU') === (b ?? '').toLocaleLowerCase('ru-RU');
export const sameUnit = (a: Unit, b: Unit) => a.houseId === b.houseId && a.part === b.part && same(a.name, b.name);

/** Развернуть присланное в отдельные места, без повторов и пустых имён. */
export function unitsOf(places: PlaceInput[]): Unit[] {
  const out: Unit[] = [];
  const add = (u: Unit) => {
    if (!out.some((x) => sameUnit(x, u))) out.push(u);
  };
  for (const p of places) {
    const entrances = (p.entrances ?? []).map(entranceName).filter(Boolean);
    const risers = (p.risers ?? []).map(clean).filter(Boolean);
    if (!entrances.length && !risers.length) add({ houseId: p.houseId, part: 'house', name: null });
    for (const name of entrances) add({ houseId: p.houseId, part: 'entrance', name });
    for (const name of risers) add({ houseId: p.houseId, part: 'riser', name });
  }
  return out;
}

/** Одно ли это место. Подъезд и стояк одного дома считаем пересечением: где проходит стояк, реестр не знает. */
export function intersects(a: Unit, b: Unit): boolean {
  if (a.houseId !== b.houseId) return false;
  if (a.part === 'house' || b.part === 'house' || a.part !== b.part) return true;
  return same(a.name, b.name);
}

export type Fit = 'whole' | 'part';

const isOff = (p: PlaceState, at: Date) => p.restoredAt === null || new Date(p.restoredAt) > at;

/** В доме к этому времени что-то уже включили: о квартире без подъезда или стояка нельзя сказать, в какой она части. */
export const partlyRestored = (places: PlaceState[], houseId: string, at: Date): boolean =>
  places.some((p) => p.houseId === houseId && p.confirmedAt !== null && p.part !== 'house' && !isOff(p, at));

/**
 * Действует ли отключение на адрес в момент at. whole — на весь дом или именно на этот подъезд;
 * part — только на часть дома, и попадает ли в неё адрес, неизвестно; null — не действует.
 * Где проходит стояк, реестр не знает: один стояк включён, а другой нет — про квартиру решает человек.
 */
export function fitOf(places: PlaceState[], houseId: string, entrance: string | null, at: Date): Fit | null {
  const here = places.filter((p) => p.houseId === houseId && p.confirmedAt !== null);
  const name = entrance ? entranceName(entrance) : null;
  const exact = name ? here.find((p) => p.part === 'entrance' && same(p.name, name)) : undefined;
  const risers = here.filter((p) => p.part === 'riser');
  const riserBack = risers.some((p) => !isOff(p, at));
  if (exact && !isOff(exact, at)) return risers.some((p) => isOff(p, at)) ? 'part' : null;
  if (exact) return riserBack ? 'part' : 'whole';
  if (here.some((p) => p.part === 'house' && isOff(p, at))) return riserBack || (!name && partlyRestored(here, houseId, at)) ? 'part' : 'whole';
  const rest = here.filter((p) => p.part !== 'house' && isOff(p, at));
  if (!rest.length) return null;
  return name && rest.every((p) => p.part === 'entrance') ? null : 'part';
}

export interface Period {
  plannedStartAt: string | Date | null;
  actualStartAt: string | Date | null;
  plannedEndAt: string | Date | null;
}

const DAY = 24 * 60 * 60_000;
export const startOf = (p: Period): Date => new Date((p.actualStartAt ?? p.plannedStartAt)!);

/** Для сравнения: неизвестный срок — сутки от начала; начавшееся не раньше чем сейчас: прошедший срок ещё не восстановление. */
function endOf(p: Period, now: Date): number {
  const start = startOf(p).getTime();
  const end = p.plannedEndAt ? new Date(p.plannedEndAt).getTime() : Math.max(now.getTime(), start) + DAY;
  return start <= now.getTime() ? Math.max(end, now.getTime()) : end;
}

export function overlap(a: Period, b: Period, now: Date): boolean {
  return startOf(a).getTime() < endOf(b, now) && startOf(b).getTime() < endOf(a, now);
}
