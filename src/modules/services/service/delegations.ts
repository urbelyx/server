// Именные полномочия для всех модулей (решение владельца 23.12): дать, прекратить, показать историю.
import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import { conflict, forbidden, HttpError, notFound } from '../../../http/errors.ts';
import { record, type JournalAction } from '../../journal/index.ts';
import { powerSpec, scopeOf, type Principal } from '../../rights/index.ts';
import * as repo from '../repo/delegations.ts';
import { getService } from '../repo/services.ts';
import { ownRights, period, reasonOf } from './terms.ts';

/** Эти виды назначают через /services/{id}/stand-ins: там свои правила (мастер, список замещения). */
export const STAND_IN_KINDS = ['deputy', 'acceptance'];

export interface DelegationInput {
  personId: string;
  kind: string;
  serviceId: string | null;
  startsAt?: string;
  endsAt?: string;
  toDeputy?: boolean;
  reason: string;
}

/** Поимённо права раздаёт только ответственный (охват org). */
function ensureOrg(me: Principal): void {
  if (scopeOf(me, 'standins.manage') !== 'org') throw forbidden();
}

export async function list(db: PoolClient, me: Principal, q: { personId?: string; serviceId?: string; kind?: string }) {
  ensureOrg(me);
  return { items: await repo.listDelegations(db, { personId: q.personId, serviceId: q.serviceId, kinds: q.kind ? [q.kind] : undefined }, 500) };
}

function checkKind(input: DelegationInput): void {
  if (STAND_IN_KINDS.includes(input.kind)) throw new HttpError(400, 'use_stand_ins', 'Заместителя и приёмку назначают в карточке службы');
  const spec = powerSpec(input.kind);
  if (!spec) throw new HttpError(400, 'unknown_kind', 'Такого вида полномочий нет');
  if (!spec.scopes.includes(input.serviceId ? 'service' : 'org')) {
    throw new HttpError(400, 'bad_scope', input.serviceId ? 'Это полномочие даётся только на всю организацию' : 'Укажите службу');
  }
  if (input.toDeputy && !input.serviceId) {
    throw new HttpError(400, 'org_not_transferable', 'Полномочие на всю организацию заместителю не передаётся');
  }
}

export async function create(db: PoolClient, me: Principal, input: DelegationInput): Promise<repo.Delegation> {
  ensureOrg(me);
  if (input.personId === me.userId) throw ownRights();
  checkKind(input);
  const row = { serviceId: input.serviceId, personId: input.personId, kind: input.kind, toDeputy: input.toDeputy ?? false, ...(await period(db, input)), reason: reasonOf(input.reason) };
  if (row.serviceId && !(await getService(db, row.serviceId))) throw notFound();
  const person = await repo.lockPerson(db, row.personId, row.serviceId);
  if (!person) throw notFound();
  if (!repo.fits(row.kind, person.position)) throw conflict('Сотрудник не состоит в этой службе или на другой должности', 'not_in_service');
  if (await repo.overlaps(db, row)) throw conflict('Такое назначение на этот срок уже есть', 'already_assigned');
  const held = await repo.inForce(db, { personId: row.personId }, await dbNow(db));
  const id = await repo.insertDelegation(db, me.orgId, me.userId, row);
  const before = { roles: person.roles, position: person.position, delegations: held.map(({ kind, serviceId }) => ({ kind, serviceId })) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'delegations.created', objectType: 'delegation', objectId: id, details: { ...row, before } });
  return (await repo.getDelegation(db, id))!;
}

export async function end(db: PoolClient, me: Principal, id: string, raw: string): Promise<repo.Delegation> {
  ensureOrg(me);
  const s = await repo.getDelegation(db, id);
  if (!s) throw notFound();
  return finish(db, me, s, reasonOf(raw), 'delegations.ended');
}

/** Прекратить и записать в журнал. Общий конец для полномочий и замещений. */
export async function finish(db: PoolClient, me: Principal, s: repo.Delegation, reason: string, action: JournalAction): Promise<repo.Delegation> {
  if (!(await repo.endDelegation(db, s.id, me.userId, reason))) throw conflict('Это назначение уже закончилось', 'already_ended');
  const details = { serviceId: s.serviceId, personId: s.personId, kind: s.kind, startsAt: s.startsAt, endsAt: s.endsAt, reason };
  await record(db, { orgId: me.orgId, actorId: me.userId, action, objectType: 'delegation', objectId: s.id, details });
  return (await repo.getDelegation(db, s.id))!;
}
