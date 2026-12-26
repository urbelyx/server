// Управляющая организация дома и служба для его заявок. Кто управляет и кто фактически работает — разные вещи:
// первое берётся из решения диспетчера или записей адреса, второе — из договорённостей и карточки дома.
import type { Queryable } from '../../../db/pool.ts';
import { bySpecific, contactReady, covers, getPartner, isDisputed, listAgreements, listPartners, type Agreement, type Partner } from '../../partners/index.ts';
import { ownersAtAddress, type OwnerRecord } from '../repo/owners.ts';
import { houseScope, type HouseScope } from '../repo/scope.ts';
import { recordsAtAddress, sameAddress, type AddressRecord } from '../repo/standing.ts';
import { serviceOfHouse } from '../repo/services.ts';
import { inSections, sectionPatterns, settlementOf } from './address.ts';
import { isLive, isService, partnerOf, standingOf, type RecordStanding } from './standing-rules.ts';

export interface HouseStanding extends RecordStanding {
  source: 'decision' | 'records';
  /** Все номера этого адреса: договорённость могла быть записана на другую запись того же дома. */
  houseIds: string[];
  scope: HouseScope | null;
}

const samePlace = (a: Pick<AddressRecord | OwnerRecord, 'address' | 'houseAddress'>) => settlementOf(a.address) === settlementOf(a.houseAddress);

/** Решения по этому адресу в том же населённом пункте, новые сверху. */
export async function decisionsFor(db: Queryable, houseId: string): Promise<OwnerRecord[]> {
  return (await ownersAtAddress(db, houseId)).filter(samePlace);
}

/** Все дома этого адреса: заявка могла попасть на соседнюю запись того же дома. Улица и номер те же, а село другое — другой дом. */
export async function housesAtAddress(db: Queryable, houseId: string): Promise<{ id: string; serviceId: string | null }[]> {
  return (await sameAddress(db, houseId)).filter((h) => h.id === houseId || h.self || samePlace(h)).map(({ id, serviceId }) => ({ id, serviceId }));
}

/** Чей дом. Своих разделов нет и никто не решал — дом свой, как раньше. */
export async function houseStanding(db: Queryable, houseId: string): Promise<HouseStanding> {
  const scope = await houseScope(db);
  const decision = (await decisionsFor(db, houseId)).find((d) => d.validTo === null);
  if (!scope && !decision) {
    const serviceId = await serviceOfHouse(db, houseId);
    return { kind: 'own', conflict: false, serviceId, ownServiceId: serviceId, partnerId: null, source: 'records', houseIds: [houseId], scope };
  }
  const records = await recordsAtAddress(db, houseId);
  const houseIds = [...new Set([houseId, ...records.filter((r) => r.self || samePlace(r)).map((r) => r.houseId)])];
  const partners = scope ? await listPartners(db) : [];
  const byRecords = scope ? standingOf(records, { own: scope.own, ignored: scope.ignored, partners }) : null;
  if (!decision) return { ...byRecords!, source: 'records', houseIds, scope };
  const own = decision.kind === 'own';
  const serviceId = own ? (byRecords?.ownServiceId ?? (await serviceOfHouse(db, houseId))) : null;
  return { kind: own ? 'own' : 'foreign', conflict: false, serviceId, ownServiceId: serviceId, partnerId: decision.partnerId, source: 'decision', houseIds, scope };
}

/** Действующие сегодня договорённости по дому, точные первыми. workTypeId: undefined — по всем видам работ. */
export async function servingAt(db: Queryable, s: HouseStanding, workTypeId?: string | null): Promise<Agreement[]> {
  return bySpecific((await listAgreements(db, { current: true })).filter((a) => covers(a, s, workTypeId)));
}

export interface HouseRecord {
  address: string;
  /** own — наш раздел; other — другая организация; service — раздел, который о принадлежности не говорит. */
  role: 'own' | 'other' | 'service';
  /** Действующая: используется и есть открытые счета. */
  live: boolean;
  partner: { id: string; title: string; kinds: Partner['kinds'] } | null;
}

/** Все записи учётной системы по этому адресу, как есть: действующие первыми. */
export async function recordsFor(db: Queryable, houseId: string): Promise<HouseRecord[]> {
  const scope = await houseScope(db);
  const partners = await listPartners(db);
  const own = sectionPatterns(scope?.own ?? []);
  return (await recordsAtAddress(db, houseId)).filter((r) => r.self || samePlace(r)).map((r) => {
    const p = partnerOf(r, partners);
    // Свои разделы не заданы — все записи свои, как и сам дом.
    const role = !scope || inSections(r.address.text, own) ? 'own' as const : isService(r, scope.ignored) ? 'service' as const : 'other' as const;
    return { address: r.address.text, role, live: isLive(r), partner: p && { id: p.id, title: p.title, kinds: p.kinds } };
  }).sort((a, b) => Number(b.live) - Number(a.live));
}

/** Известно ли, чей дом: заданы свои разделы или решил диспетчер. */
const isKnown = (s: HouseStanding) => s.scope !== null || s.source === 'decision';

export type HouseAttention = 'foreign_house' | 'house_unclear' | 'work_conflict' | 'no_area';

export interface HousePlace {
  serviceId: string | null;
  /** Дом не свой, неясно чей, спорный исполнитель (work_conflict) либо наш без участка (no_area) — задача ждёт диспетчера с этой причиной. */
  attention?: HouseAttention;
}

/**
 * Куда идёт обычная заявка по дому. Свой дом: наша служба по записи на этот вид работ, иначе участок из карточки;
 * участок не подтверждён — диспетчеру, чтобы он определил ЖЭУ (владелец 23.12.2026), подсказка внешней системы не в счёт.
 * Вторая управляющая организация по записям или две равные договорённости на этот вид работ — всегда диспетчеру. Другие
 * организации у дома (ресурсы, расчёты, без подтверждённой функции) направление не меняют. Чужой дом: договорённость «работаем мы»,
 * иначе при включённом запрете (foreign_to_dispatcher) — диспетчеру, при выключенном — участок из карточки, как раньше.
 */
export async function placeOfHouse(db: Queryable, houseId: string | null, workTypeId: string | null): Promise<HousePlace> {
  if (!houseId) return (await houseScope(db))?.foreignToDispatcher ? { serviceId: null, attention: 'house_unclear' } : { serviceId: null };
  const s = await houseStanding(db, houseId);
  const card = async () => s.serviceId ?? (await serviceOfHouse(db, houseId));
  if (s.conflict) return { serviceId: null, attention: 'house_unclear' };
  const serving = await servingAt(db, s, workTypeId);
  if (isDisputed(serving)) return { serviceId: null, attention: 'work_conflict' };
  // Самая точная запись: общая «работаем мы» не перебивает точную «работает другая организация».
  const first = serving.find((a) => !a.emergencyOnly);
  const ours = first?.performer === 'us' ? first : undefined;
  if (s.kind === 'own') {
    const serviceId = ours?.serviceId ?? s.serviceId;
    // Свои дома не заданы и никто не решал — «наш» только по умолчанию: дальше решают передача и вид работ, как раньше.
    return serviceId || !isKnown(s) ? { serviceId } : { serviceId: null, attention: 'no_area' };
  }
  if (s.kind === 'foreign' && ours) return { serviceId: ours.serviceId ?? (await card()) };
  if (!s.scope?.foreignToDispatcher) return { serviceId: await card() };
  return { serviceId: null, attention: s.kind === 'foreign' ? 'foreign_house' : 'house_unclear' };
}

/**
 * Чьи контакты дать жителю чужого дома вместо заявки: исполнитель по договорённости на этот вид работ, иначе управляющая.
 * null — дом не чужой, запрет выключен, работаем мы либо телефон не проверен.
 */
export async function contactsForHouse(db: Queryable, houseId: string, workTypeId: string | null): Promise<Partner | null> {
  if ((await placeOfHouse(db, houseId, workTypeId)).attention !== 'foreign_house') return null;
  const s = await houseStanding(db, houseId);
  const theirs = (await servingAt(db, s, workTypeId)).find((a) => a.performer === 'partner' && !a.emergencyOnly);
  const id = theirs?.partnerId ?? s.partnerId;
  const partner = id ? await getPartner(db, id) : null;
  return partner && contactReady(partner) ? partner : null;
}

/** Можно ли дать жителю контакты этой организации: по нашему дому — только если она по записи делает этот вид работ. */
export async function mayGiveContacts(db: Queryable, houseId: string, workTypeId: string | null, partnerId: string): Promise<boolean> {
  const s = await houseStanding(db, houseId);
  if (s.kind !== 'own' || !isKnown(s)) return true;
  return (await servingAt(db, s, workTypeId)).some((a) => a.performer === 'partner' && a.partnerId === partnerId);
}
