import type { PoolClient } from 'pg';
import { conflict, forbidden, fromDbError, notFound } from '../../../http/errors.ts';
import {
  endAllSessions, endSession, issueLoginCode, loginStates, loginsOf, resetSecondFactor, revokeAllFor, sessionsOf, setCredentials,
  unlockLogin,
} from '../../auth/index.ts';
import { record } from '../../journal/index.ts';
import { allowsService, serviceFilter, type Principal } from '../../rights/index.ts';
import * as repo from '../repo/people.ts';
import { changesOf, checkAppointment, checkKnownRoles, ensureMayAppoint, ensureMayManage } from './appoint.ts';
import { checkEmployer, employersOf, type Employer } from './employer.ts';
import { leaving } from './leaving.ts';
import { moving } from './moving.ts';

export interface PersonInput extends repo.PersonFields {
  memberships?: repo.Membership[];
  /** Основание назначения или перевода. */
  reason?: string;
  /** Перевод: будущие смены в прежних службах убрать. Без этого при таких сменах отказ. */
  removeShifts?: boolean;
}

/** С охватом «служба» можно видеть и менять только людей своих служб и ставить их только в свои службы. */
function checkServices(me: Principal, permission: string, serviceIds: string[]): void {
  if (serviceIds.some((id) => !allowsService(me, permission, id))) throw forbidden();
}

export type Person = Omit<repo.Person, 'employerId'> & { employer: Employer | null; hasLogin: boolean; lockedUntil: string | null };

async function withLogin(db: PoolClient, list: repo.Person[]): Promise<Person[]> {
  const states = await loginStates(db, list.map((p) => p.id));
  const employer = await employersOf(db, list);
  return list.map(({ employerId, ...p }) => {
    const locked = states.get(p.id);
    return { ...p, employer: employer(employerId), hasLogin: states.has(p.id), lockedUntil: locked ? locked.toISOString() : null };
  });
}

export async function load(db: PoolClient, id: string): Promise<Person> {
  const [p] = await withLogin(db, [(await repo.getPerson(db, id))!]);
  return p!;
}

function visible(me: Principal, p: repo.Person): boolean {
  const filter = serviceFilter(me, 'people.view');
  return filter === null || p.memberships.some((m) => filter.includes(m.serviceId));
}

export async function list(db: PoolClient, me: Principal, f: { serviceId?: string; active?: boolean }) {
  return withLogin(db, await repo.listPeople(db, { ...f, serviceIds: serviceFilter(me, 'people.view') }));
}

export async function get(db: PoolClient, me: Principal, id: string): Promise<Person> {
  const p = await repo.getPerson(db, id);
  if (!p || !visible(me, p)) throw notFound();
  return load(db, id);
}

/** Сотрудник, которым можно управлять: виден, все его службы в охвате people.manage и права не шире допустимых. */
export async function manageable(db: PoolClient, me: Principal, id: string): Promise<repo.Person> {
  const p = await controllable(db, me, id, 'people.manage');
  ensureMayManage(me, p);
  return p;
}

/** То же для любого права с охватом службы (например, duty.manage). */
export async function controllable(db: PoolClient, me: Principal, id: string, permission: string): Promise<repo.Person> {
  const p = await repo.getPerson(db, id);
  if (!p || !visible(me, p)) throw notFound();
  checkServices(me, permission, p.memberships.map((m) => m.serviceId));
  return p;
}

/** Может ли управлять сотрудником (без исключения). */
export async function canManage(db: PoolClient, me: Principal, id: string): Promise<boolean> {
  try {
    await manageable(db, me, id);
    return true;
  } catch {
    return false;
  }
}

export async function credentials(db: PoolClient, me: Principal, id: string, login: string, temp: string) {
  await manageable(db, me, id);
  await setCredentials(db, me, id, login, temp);
}

/** Входы сотрудника и их завершение (потерян телефон), попытки входа — тому, кто им управляет. */
export async function sessions(db: PoolClient, me: Principal, id: string) {
  await manageable(db, me, id);
  return sessionsOf(db, id, me.sessionId);
}
/** Снять блокировку входа после неверных паролей; повтор безопасен. */
export async function unlock(db: PoolClient, me: Principal, id: string) {
  await manageable(db, me, id);
  await unlockLogin(db, id);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.unlock', objectType: 'person', objectId: id, details: {} });
}
export async function endOne(db: PoolClient, me: Principal, id: string, sessionId: string) {
  await manageable(db, me, id);
  await endSession(db, me, id, sessionId);
}
export async function endAll(db: PoolClient, me: Principal, id: string) {
  await manageable(db, me, id);
  await endAllSessions(db, me, id);
}
export async function logins(db: PoolClient, me: Principal, id: string, limit: number) {
  await manageable(db, me, id);
  return loginsOf(db, id, limit);
}

/** Код входа в приложение — только работнику (одна роль worker) и только активному. */
export async function loginCode(db: PoolClient, me: Principal, id: string) {
  const p = await manageable(db, me, id);
  if (!p.active) throw conflict('Сотрудник отключён', 'inactive');
  if (p.roles.length !== 1 || p.roles[0] !== 'worker') {
    throw conflict('Код входа выдаётся только работнику. Остальные входят по логину и паролю', 'not_worker');
  }
  return issueLoginCode(db, me, id);
}

/** Сбросить второй шаг сотрудника (потерян телефон). */
export async function resetTwoStep(db: PoolClient, me: Principal, id: string) {
  await manageable(db, me, id);
  await resetSecondFactor(db, me, id);
}

async function saveMemberships(db: PoolClient, me: Principal, personId: string, list: repo.Membership[]) {
  try {
    await repo.setMemberships(db, me.orgId, personId, list);
  } catch (err) {
    throw fromDbError(err) ?? err;
  }
}

export async function create(db: PoolClient, me: Principal, input: PersonInput): Promise<Person> {
  const roles = input.roles ?? [];
  checkKnownRoles(roles);
  ensureMayAppoint(me, [], roles);
  await checkEmployer(db, me, null, input.employerId);
  const memberships = input.memberships ?? [];
  const id = await repo.insertPerson(db, me.orgId, input).catch((e) => Promise.reject(fromDbError(e) ?? e));
  await saveMemberships(db, me, id, memberships);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.created', objectType: 'person', objectId: id, details: { roles, memberships, reason: input.reason ?? null } });
  return load(db, id);
}

/** Имя и телефон — people.manage; роли, службы, активность — people.appoint с основанием и не себе. */
export async function update(db: PoolClient, me: Principal, id: string, input: PersonInput): Promise<Person> {
  const { memberships, roles, active, reason, removeShifts, ...fields } = input;
  checkKnownRoles(roles ?? []);
  if (active === false) await leaving()?.lock(db, me.orgId);
  if (memberships) await moving()?.lock(db, id);
  await repo.lockPerson(db, id);
  const p = await manageable(db, me, id);
  await checkEmployer(db, me, p.employerId, input.employerId);
  const change = changesOf(p, { roles, memberships, active });
  if (change) checkAppointment(me, p, change, reason);
  await repo.updatePerson(db, id, { ...fields, roles: change?.roles, active: change?.active }).catch((e) => Promise.reject(fromDbError(e) ?? e));
  if (change?.memberships) {
    const left = p.memberships.map((m) => m.serviceId).filter((s) => !change.memberships!.some((m) => m.serviceId === s));
    if (left.length) await moving()?.leave(db, { orgId: me.orgId, actorId: me.userId, personId: id, left, removeShifts: removeShifts === true });
    await saveMemberships(db, me, id, change.memberships);
  }
  if (change?.active === false) {
    await revokeAllFor(db, id);
    await leaving()?.withdraw(db, { orgId: me.orgId, actorId: me.userId, personId: id });
  }
  const before = change && { roles: p.roles, memberships: p.memberships, active: p.active };
  const details = { changed: [...Object.keys(fields), ...Object.keys(change ?? {})], ...(change ? { before, after: { ...before, ...change }, reason } : {}) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.updated', objectType: 'person', objectId: id, details });
  return load(db, id);
}
