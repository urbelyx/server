import type { PoolClient } from 'pg';
import { badRequest, conflict, fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/agreements.ts';
import { getPartner } from '../repo/partners.ts';

export type AgreementInput = Pick<repo.Agreement, 'performer' | 'houses' | 'basis' | 'validFrom'> &
  Partial<Omit<repo.Agreement, 'id' | 'partnerTitle'>>;

/** Дом глазами договорённости: чей он и под какими номерами заведён. */
export interface AgreementHouse {
  kind: 'own' | 'foreign' | 'unclear';
  partnerId: string | null;
  houseIds: string[];
}

/** Относится ли договорённость к дому и виду работ. workTypeId: undefined — любой, null — вид работ не определён. */
export function covers(a: repo.Agreement, house: AgreementHouse, workTypeId: string | null | undefined): boolean {
  if (workTypeId !== undefined && a.workTypeIds && !(workTypeId && a.workTypeIds.includes(workTypeId))) return false;
  // Наша служба: на своих домах действует только запись нашей организации, на чужих — только запись их организации.
  if (a.performer === 'us' && (a.partnerId === null) !== (house.kind === 'own')) return false;
  if (a.houses === 'listed') return house.houseIds.some((id) => a.houseIds.includes(id));
  if (a.houses === 'own') return house.kind === 'own';
  return house.kind === 'foreign' && house.partnerId === a.partnerId;
}

const rank = (a: repo.Agreement) => (a.workTypeIds ? 0 : 2) + (a.houses === 'listed' ? 0 : 1);

/**
 * Конфликт ответственности: две одинаково точные действующие записи отдают обычную работу разным исполнителям.
 * Список — уже по этому дому и виду работ, точные первыми.
 */
export function isDisputed(list: repo.Agreement[]): boolean {
  const usual = list.filter((a) => !a.emergencyOnly);
  const best = usual.filter((a) => rank(a) === rank(usual[0]!));
  return new Set(best.map((a) => (a.performer === 'us' ? `us:${a.serviceId}` : `partner:${a.partnerId}`))).size > 1;
}

/** Точная важнее общей: сначала с видами работ, затем со списком домов, затем начавшаяся позже (так отдаёт база). */
export function bySpecific(list: repo.Agreement[]): repo.Agreement[] {
  return [...list].sort((a, b) => rank(a) - rank(b));
}

function check(i: AgreementInput): void {
  if (!i.basis.trim()) throw badRequest('Нужно основание договорённости');
  if (i.performer === 'partner' && i.serviceId) throw badRequest('Наша служба указывается, только если работаем мы');
  if (!i.partnerId && (i.performer !== 'us' || !i.serviceId || i.houses === 'partner')) throw badRequest('Для своих домов нужны наша служба и дома: все или по списку');
  if (i.performer === 'us' && i.referralAllowed) throw badRequest('Передача разрешается, только если работу делает другая организация');
  if ((i.houses === 'listed') !== Boolean(i.houseIds?.length)) throw badRequest('Список домов нужен только для отдельных домов');
  if (i.validTo && i.validTo < i.validFrom) throw badRequest('Окончание раньше начала');
}

export async function create(db: PoolClient, me: Principal, i: AgreementInput): Promise<repo.Agreement> {
  check(i);
  const partnerId = i.partnerId ?? null;
  if (partnerId && !(await getPartner(db, partnerId))?.active) throw badRequest('Организация не найдена или в архиве');
  const houseIds = i.houseIds ?? [];
  if ((await repo.countKnown(db, 'houses', houseIds)) !== houseIds.length) throw badRequest('Дом из списка не найден');
  const work = i.workTypeIds ?? null;
  if (work && (await repo.countKnown(db, 'work_types', work)) !== work.length) throw badRequest('Вид работ из списка не найден');
  const id = await repo.insertAgreement(db, me.orgId, me.userId, {
    ...i, partnerId, basis: i.basis.trim(), serviceId: i.serviceId ?? null, houseIds, workTypeIds: work, emergencyOnly: i.emergencyOnly ?? false,
    referralAllowed: i.referralAllowed ?? false, validTo: i.validTo ?? null,
  }).catch((e) => Promise.reject(fromDbError(e) ?? e));
  const details = { partnerId, performer: i.performer, serviceId: i.serviceId ?? null, houses: i.houses, validFrom: i.validFrom };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'agreements.created', objectType: 'agreement', objectId: id, details });
  return (await repo.getAgreement(db, id))!;
}

export async function end(db: PoolClient, me: Principal, id: string, validTo: string): Promise<repo.Agreement> {
  if (!(await repo.getAgreement(db, id))) throw notFound();
  if (!(await repo.endAgreement(db, id, validTo, me.userId))) throw conflict('Дата раньше начала или договорённость уже закончилась', 'bad_period');
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'agreements.ended', objectType: 'agreement', objectId: id, details: { validTo } });
  return (await repo.getAgreement(db, id))!;
}
