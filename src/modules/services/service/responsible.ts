// Кто сейчас отвечает за службу: начальник, заместители, кто принимает работу (решения владельца 23.12).
import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import type { Queryable } from '../../../db/pool.ts';
import { grantsForRoles, hasPermission, powersWith, roleCodes, type HeldPower, type Principal } from '../../rights/index.ts';
import { absentAt, type AbsenceKind } from '../repo/absences.ts';
import { byRoles, inForce } from '../repo/delegations.ts';
import * as repo from '../repo/stand-ins.ts';
import { reasonSeenFor } from './absence-reason.ts';
import { STAND_IN_KINDS } from './delegations.ts';
import { getVisible } from './services.ts';

export interface ResponsiblePerson {
  personId: string;
  personName: string;
  available: boolean;
  /** Почему недоступен: вид отсутствия, offline или absent — тому, кому причина не видна. Пустой график смен недоступностью не считается. */
  reason: AbsenceKind | 'offline' | 'absent' | null;
  automatic?: boolean;
}

export interface DutyChain {
  chiefs: ResponsiblePerson[];
  deputies: ResponsiblePerson[];
  acceptors: ResponsiblePerson[];
}

/**
 * Начальник → назначенные заместители → первый доступный из утверждённого порядка.
 * Порядок вступает сам, только когда нет ни доступного начальника, ни доступного назначенного заместителя.
 */
export async function dutyChain(db: Queryable, serviceId: string, moment?: string): Promise<DutyChain> {
  const at = moment ?? (await dbNow(db));
  const members = await repo.membersOf(db, serviceId);
  const named = await inForce(db, { serviceId }, at);
  const order = await repo.deputyOrder(db, serviceId);
  const absent = await absentAt(db, [...new Set([...members, ...named, ...order].map((p) => p.personId))], at);
  const person = (p: repo.Candidate): ResponsiblePerson => {
    const reason = absent.get(p.personId) ?? null;
    return { personId: p.personId, personName: p.personName, available: reason === null, reason };
  };
  const chiefs = members.filter((m) => m.position === 'chief' && hasPermission(m.roles, 'tasks.confirm')).map(person);
  const deputies = named.filter((s) => s.kind === 'deputy').map(person);
  if (![...chiefs, ...deputies].some((p) => p.available)) {
    const acting = order.map(person).find((p) => p.available);
    if (acting) deputies.push({ ...acting, automatic: true });
  }
  const masters = named.filter((s) => s.kind === 'acceptance').map(person);
  const seen = new Set<string>();
  const acceptors = [...chiefs, ...deputies, ...masters].filter((p) => !seen.has(p.personId) && seen.add(p.personId));
  return { chiefs, deputies, acceptors };
}

/** Личные полномочия начальников по этой службе, которые при выдаче разрешили передать заместителю. */
async function chiefPowers(db: Queryable, serviceId: string, chain: DutyChain, at: string): Promise<string[]> {
  const chiefs = new Set(chain.chiefs.map((p) => p.personId));
  const held = (await inForce(db, { serviceId }, at)).filter((p) => p.serviceId === serviceId && p.toDeputy && chiefs.has(p.personId));
  return [...new Set(held.map((p) => p.kind).filter((k) => !STAND_IN_KINDS.includes(k)))];
}

/** Именные полномочия человека сейчас — вместе с ролями это его права (вход, http/authenticate.ts). */
export async function standInsOf(db: Queryable, personId: string): Promise<HeldPower[]> {
  const at = await dbNow(db);
  const result: HeldPower[] = (await inForce(db, { personId }, at)).map(({ serviceId, kind }) => ({ serviceId, kind, asDeputy: kind === 'deputy' }));
  const deputyIn = result.filter((p) => p.kind === 'deputy').map((p) => p.serviceId!);
  for (const serviceId of new Set([...deputyIn, ...(await repo.orderedIn(db, personId))])) {
    const chain = await dutyChain(db, serviceId, at);
    if (!chain.deputies.some((p) => p.personId === personId)) continue;
    if (!deputyIn.includes(serviceId)) result.push({ serviceId, kind: 'deputy', asDeputy: true });
    for (const kind of await chiefPowers(db, serviceId, chain, at)) result.push({ serviceId, kind, asDeputy: true });
  }
  return result;
}

export interface Holder extends ResponsiblePerson {
  /** role — по роли, delegation — поимённо, deputy — как заместитель начальника. */
  via: 'role' | 'delegation' | 'deputy';
}

/** Кто в указанный момент (по умолчанию сейчас) имеет право в службе и доступен ли. Для приёмки работ — dutyChain: там правила строже роли. */
export async function holdersOf(db: Queryable, permission: string, serviceId: string, moment?: string): Promise<Holder[]> {
  const at = moment ?? (await dbNow(db));
  const rolesFor = (scope: string) => roleCodes().filter((r) => grantsForRoles([r]).some((g) => g.permission === permission && g.scope === scope));
  const kinds = powersWith(permission);
  const chain = await dutyChain(db, serviceId, at);
  const inherited = kinds.includes('deputy') || (await chiefPowers(db, serviceId, chain, at)).some((k) => kinds.includes(k));
  const found = [
    ...(await inForce(db, { serviceId }, at)).filter((p) => kinds.includes(p.kind) && p.kind !== 'deputy').map((p) => ({ ...p, via: 'delegation' as const })),
    ...(inherited ? chain.deputies : []).map((p) => ({ ...p, via: 'deputy' as const })),
    ...(await byRoles(db, serviceId, permission, rolesFor('org'), rolesFor('service'))).map((p) => ({ ...p, via: 'role' as const })),
  ];
  const absent = await absentAt(db, [...new Set(found.map((p) => p.personId))], at);
  const seen = new Set<string>();
  return found.filter((p) => !seen.has(p.personId) && seen.add(p.personId)).map(({ personId, personName, via }) => {
    const reason = absent.get(personId) ?? null;
    return { personId, personName, available: reason === null, reason, via };
  });
}

/** Дежурные диспетчеры; смена не заполнена — все доступные, onDuty: false. */
export async function dispatchersAt(db: Queryable, moment?: string): Promise<{ personIds: string[]; onDuty: boolean }> {
  const at = moment ?? (await dbNow(db));
  const all = await repo.dispatchers(db, at);
  const absent = await absentAt(db, all.map((d) => d.personId), at);
  const free = all.filter((d) => !absent.has(d.personId));
  const duty = free.filter((d) => d.onDuty);
  return { personIds: (duty.length ? duty : free).map((d) => d.personId), onDuty: duty.length > 0 };
}

export async function responsible(db: PoolClient, me: Principal, serviceId: string): Promise<DutyChain> {
  await getVisible(db, me, serviceId);
  const chain = await dutyChain(db, serviceId);
  const seen = await reasonSeenFor(db, me, [...chain.chiefs, ...chain.deputies, ...chain.acceptors].map((p) => p.personId));
  const shown = (p: ResponsiblePerson): ResponsiblePerson => (p.available || p.reason === 'offline' || seen(p.personId) ? p : { ...p, reason: 'absent' });
  return { chiefs: chain.chiefs.map(shown), deputies: chain.deputies.map(shown), acceptors: chain.acceptors.map(shown) };
}
