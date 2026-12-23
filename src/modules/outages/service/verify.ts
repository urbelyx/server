// Можно ли считать обращение вызванным отключением (решение владельца 23.12.2026). Одно правило для звонков, бота и диспетчера.
import type { Queryable } from '../../../db/pool.ts';
import { getOutage, type OutageFull } from '../repo/outages.ts';
import { matches, type OutageMatch, type Where } from './match.ts';
import { fitOf, startOf } from './places.ts';
import { complaintOf, type Addition } from './words.ts';

/** Обращение глазами отключения. */
export interface Claim extends Omit<Where, 'houseId'> {
  houseId: string | null;
  /** Открытый признак опасности. */
  hazard: boolean;
  /** Вид работ и тема, как её записали. */
  topics: (string | null)[];
  text: string | null;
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

/**
 * null — дом, время, ресурс и зона совпали, опасности и своей неисправности нет. reason_needed — однозначно не понять:
 * решает диспетчер с причиной. Остальные отказы причиной не обходятся.
 */
export async function verify(db: Queryable, o: OutageFull, c: Claim): Promise<Refusal | null> {
  if (c.hazard) return refuse('hazard_open');
  const at = new Date(c.at);
  const fit = c.houseId !== null && startOf(o) <= at ? fitOf(o.places, c.houseId, c.entrance ?? null, at) : null;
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
  // Дописал о другом ресурсе — он тоже должен быть отключён.
  const isWater = o.resource === 'cold_water' || o.resource === 'hot_water';
  const later = [...(c.added?.resources ?? []), ...(c.added?.water && !isWater ? ['cold_water' as const] : [])];
  for (const other of later) {
    if (other !== o.resource && !(await matches(db, other, { ...c, houseId: c.houseId! }, false)).length) return refuse('other_resource');
  }
  if (c.added?.unclear) return unsure('Житель дописал к заявке, и из слов не понять, об отключении ли это. Прочитайте переписку');
  if (!said.resources.length || water) return unsure('Из обращения не понять, какого ресурса нет');
  if (said.otherwise.length && !said.otherwise.includes(o.resource)) return unsure('Вид работ говорит об одном ресурсе, а житель — о другом');
  if (!said.lack) return unsure('Из обращения не понять, что ресурса нет совсем');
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
