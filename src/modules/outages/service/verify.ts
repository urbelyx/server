// Можно ли считать обращение вызванным отключением (решение владельца 23.12.2026). Одно правило для звонков, бота и диспетчера.
import type { Queryable } from '../../../db/pool.ts';
import { getOutage, type OutageFull } from '../repo/outages.ts';
import { matches, type OutageMatch, type Where } from './match.ts';
import { fitOf, partlyRestored, startOf, type Fit } from './places.ts';
import { complaintOf, type Addition } from './words.ts';

/** Обращение глазами отключения. */
export interface Claim extends Omit<Where, 'houseId'> {
  houseId: string | null;
  /** Открытый признак опасности. */
  hazard: boolean;
  /** Вид работ и тема, как её записали. */
  topics: (string | null)[];
  text: string | null;
  /** Адрес, как он записан: его слова в тексте понятны. */
  place?: string | null;
  /** Что житель дописал к заявке потом. */
  added?: Addition;
}

export interface Refusal {
  code: 'hazard_open' | 'not_covered' | 'own_fault' | 'other_resource' | 'reason_needed';
  message: string;
}

const REFUSAL: Record<Refusal['code'], string> = {
  hazard_open: 'В обращении есть признак опасности. Сначала решите по сигналу, авария ли это',
  not_covered: 'Обращение не относится к этому отключению: другой дом, подъезд или время',
  own_fault: 'Похоже на отдельную неисправность. Направьте на ремонт',
  other_resource: 'Житель сообщает о другом ресурсе. Направьте на ремонт',
  reason_needed: '',
};
const refuse = (code: Refusal['code'], message = REFUSAL[code]): Refusal => ({ code, message });
const unsure = (why: string) => refuse('reason_needed', `${why}. Подтвердите отдельно и укажите причину`);

/** Дописал о другом ресурсе — он тоже должен быть отключён. */
async function addedOther(db: Queryable, o: OutageFull, where: Where, added: Addition): Promise<boolean> {
  const isWater = o.resource === 'cold_water' || o.resource === 'hot_water';
  for (const other of [...(added.resources ?? []), ...(added.water && !isWater ? ['cold_water' as const] : [])]) {
    if (other !== o.resource && !(await matches(db, other, where, false)).length) return true;
  }
  return false;
}

export type AfterLink = 'stays' | 'repair' | 'outage_check' | 'outage_overdue';

/**
 * Обращение уже закрыто этим отключением, и житель дописал ещё. stays — о том же, и отключение идёт; repair — своя
 * неисправность, другой ресурс или отключение по адресу уже закончилось; остальное решает диспетчер, это пометка заявки.
 */
export async function afterLink(db: Queryable, outageId: string, where: Omit<Where, 'at'>, added: Addition): Promise<AfterLink> {
  const o = await getOutage(db, outageId);
  const now = new Date();
  if (added.own || !o || (await addedOther(db, o, { ...where, at: now.toISOString() }, added))) return 'repair';
  const waits = o.plannedEndAt && o.plannedEndAt < now ? 'outage_overdue' : 'outage_check';
  if (added.unclear) return waits;
  if (!added.water && !added.resources?.length) return 'stays';
  const fit = o.state === 'confirmed' ? fitOf(o.places, where.houseId, where.entrance ?? null, now) : null;
  if (!fit) return 'repair';
  // Часть дома уже включили: у жителя может быть своя неисправность, а может, до него ещё не дошли.
  if (fit === 'part' && partlyRestored(o.places, where.houseId, now)) return waits;
  return waits === 'outage_overdue' ? waits : 'stays';
}

/** Действовало ли отключение по адресу обращения, когда оно поступило. */
export function fitAt(o: OutageFull, c: Pick<Claim, 'houseId' | 'entrance' | 'at'>): Fit | null {
  const at = new Date(c.at);
  return c.houseId !== null && startOf(o) <= at ? fitOf(o.places, c.houseId, c.entrance ?? null, at) : null;
}

/** То же по номеру отключения; отменённое не действовало никогда. */
export async function covers(db: Queryable, outageId: string, c: Pick<Claim, 'houseId' | 'entrance' | 'at'>): Promise<boolean> {
  const o = await getOutage(db, outageId);
  return o !== null && o.state !== 'cancelled' && fitAt(o, c) !== null;
}

/**
 * null — дом, время, ресурс и зона совпали, опасности и своей неисправности нет, понятны все слова. reason_needed — однозначно не понять:
 * решает диспетчер с причиной. Остальные отказы причиной не обходятся.
 */
export async function verify(db: Queryable, o: OutageFull, c: Claim): Promise<Refusal | null> {
  if (c.hazard) return refuse('hazard_open');
  const fit = fitAt(o, c);
  if (!fit) return refuse('not_covered');
  const said = complaintOf(c);
  if (said.own || c.added?.own) return refuse('own_fault');
  const water = said.anyWater && o.resource === 'hot_water';
  if (said.resources.length && !said.resources.includes(o.resource) && !water) return refuse('other_resource');
  // Названо несколько ресурсов — отключены должны быть все.
  for (const other of said.resources) {
    if (other === o.resource || (water && other === 'cold_water')) continue;
    if (!(await matches(db, other, { ...c, houseId: c.houseId! }, false)).length) return refuse('other_resource');
  }
  if (await addedOther(db, o, { ...c, houseId: c.houseId! }, c.added ?? {})) return refuse('other_resource');
  if (c.added?.unclear) return unsure('Житель дописал к заявке, и из слов не понять, об отключении ли это. Прочитайте переписку');
  if (!said.resources.length || water) return unsure('Из обращения не понять, какого ресурса нет');
  if (said.otherwise.length && !said.otherwise.includes(o.resource)) return unsure('Вид работ говорит об одном ресурсе, а житель — о другом');
  if (!said.lack) return unsure('Из обращения не понять, что ресурса нет совсем');
  if (!said.known) return unsure('В обращении есть слова, по которым не понять, только ли в отключении дело. Прочитайте его');
  if (fit === 'part') return unsure('Отключена часть дома, а относится ли к ней эта квартира, неизвестно');
  return null;
}

/**
 * У обращения, которое ждёт проверки, исправили адрес или описание: какое отключение подходит теперь. Прежнее, если подходит,
 * остаётся; неоднозначное тоже ждёт диспетчера. null — ни одно, обращение становится самостоятельной заявкой.
 */
export async function rematchOutage(db: Queryable, outageId: string, c: Claim): Promise<OutageMatch | null> {
  const before = await getOutage(db, outageId);
  if (!before || !c.houseId) return null;
  const found: OutageMatch[] = [];
  for (const resource of new Set([before.resource, ...complaintOf(c).resources])) {
    found.push(...(await matches(db, resource, { ...c, houseId: c.houseId }, false)));
  }
  found.sort((a, b) => Number(b.outage.id === outageId) - Number(a.outage.id === outageId));
  let doubtful: OutageMatch | null = null;
  for (const m of found) {
    const refusal = await verify(db, m.outage, c);
    if (!refusal) return m;
    if (refusal.code === 'reason_needed') doubtful ??= m;
  }
  return doubtful;
}
