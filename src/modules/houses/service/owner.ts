// Решение диспетчера «чей дом» и карточка принадлежности.
import type { PoolClient } from 'pg';
import { badRequest, conflict, forbidden, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { getPartner } from '../../partners/index.ts';
import { namesOf } from '../../people/index.ts';
import { scopeOf, type Principal } from '../../rights/index.ts';
import { houseExists } from '../repo/houses.ts';
import { canonicalHouseId } from '../repo/merge.ts';
import { closeOwner, insertOwner, lockAddress } from '../repo/owners.ts';
import { decisionsFor, houseStanding, recordsFor, servingAt } from './standing.ts';

export interface OwnerInput {
  kind: 'own' | 'partner' | 'by_records';
  partnerId?: string;
  validFrom?: string;
  basis: string;
}

export async function standingCard(db: PoolClient, houseId: string, workTypeId?: string) {
  if (!(await houseExists(db, houseId))) throw notFound();
  const s = await houseStanding(db, houseId);
  const decisions = await decisionsFor(db, houseId);
  const names = await namesOf(db, [...new Set(decisions.flatMap((d) => d.createdBy ?? []))]);
  return {
    kind: s.kind, source: s.source, serviceId: s.serviceId, partner: s.partnerId ? await getPartner(db, s.partnerId) : null,
    serving: await servingAt(db, s, workTypeId), records: await recordsFor(db, houseId),
    history: decisions.map((d) => ({
      id: d.id, kind: d.kind, partnerId: d.partnerId, partnerTitle: d.partnerTitle, validFrom: d.validFrom, validTo: d.validTo,
      basis: d.basis, createdByName: d.createdBy ? (names.get(d.createdBy) ?? null) : null,
    })),
  };
}

/** Проверить решение и вернуть время, с которого оно действует. */
async function check(db: PoolClient, i: OwnerInput): Promise<string> {
  if (!i.basis.trim()) throw badRequest('Нужно основание решения');
  if ((i.kind === 'partner') !== Boolean(i.partnerId)) throw badRequest('Организация указывается только для чужого дома');
  if (i.partnerId && !(await getPartner(db, i.partnerId))?.active) throw badRequest('Организация не найдена или в архиве');
  const at = i.validFrom ? new Date(i.validFrom) : new Date();
  if (at.getTime() > Date.now()) throw badRequest('Начало решения не может быть в будущем');
  return at.toISOString();
}

export async function setOwner(db: PoolClient, me: Principal, givenId: string, i: OwnerInput) {
  // Решение меняет путь всех заявок дома, поэтому нужен охват на всю организацию, а не на свою службу.
  if (scopeOf(me, 'tasks.assign') !== 'org') throw forbidden();
  if (!(await houseExists(db, givenId))) throw notFound();
  const houseId = await canonicalHouseId(db, givenId);
  await lockAddress(db, houseId);
  // Время по умолчанию — после ожидания очереди: иначе второе решение начнётся раньше первого.
  const at = await check(db, i);
  const open = (await decisionsFor(db, houseId)).filter((d) => d.validTo === null);
  if (open.some((d) => new Date(d.validFrom).getTime() > Date.parse(at))) throw conflict('Прежнее решение начинается позже', 'bad_period');
  if (i.kind === 'by_records' && open.length === 0) throw conflict('Решения по этому дому нет', 'no_decision');
  for (const d of open) await closeOwner(db, d.id, at, me.userId);
  if (i.kind !== 'by_records') {
    await insertOwner(db, me.orgId, { houseId, kind: i.kind, partnerId: i.partnerId ?? null, basis: i.basis.trim(), validFrom: at, by: me.userId });
  }
  const details = { kind: i.kind, partnerId: i.partnerId ?? null, validFrom: at, closed: open.map((d) => d.id) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'houses.owner', objectType: 'house', objectId: houseId, details });
  return standingCard(db, houseId);
}
