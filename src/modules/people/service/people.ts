import type { PoolClient } from 'pg';
import { loadContract } from '../../../contract/index.ts';
import { badRequest, conflict, forbidden, fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { allowsService, serviceFilter, type Principal } from '../../rights/index.ts';
import * as repo from '../repo/people.ts';

export interface PersonInput extends repo.PersonFields {
  memberships?: repo.Membership[];
}

function checkRoles(roles: string[] | undefined): void {
  if (!roles) return;
  const known = new Set(loadContract().roles.map((r) => r.code));
  const unknown = roles.filter((r) => !known.has(r));
  if (unknown.length > 0) throw badRequest(`Неизвестные роли: ${unknown.join(', ')}`);
}

/** С охватом «служба» можно видеть и менять только людей своих служб и ставить их только в свои службы. */
function checkServices(me: Principal, permission: string, serviceIds: string[]): void {
  if (serviceIds.some((id) => !allowsService(me, permission, id))) throw forbidden();
}

function visible(me: Principal, p: repo.Person): boolean {
  const filter = serviceFilter(me, 'people.view');
  return filter === null || p.memberships.some((m) => filter.includes(m.serviceId));
}

export async function list(db: PoolClient, me: Principal, f: { serviceId?: string; active?: boolean }) {
  return repo.listPeople(db, { ...f, serviceIds: serviceFilter(me, 'people.view') });
}

export async function get(db: PoolClient, me: Principal, id: string): Promise<repo.Person> {
  const p = await repo.getPerson(db, id);
  if (!p || !visible(me, p)) throw notFound();
  return p;
}

async function saveMemberships(db: PoolClient, me: Principal, personId: string, list: repo.Membership[]) {
  try {
    await repo.setMemberships(db, me.orgId, personId, list);
  } catch (err) {
    if ((err as { code?: string }).code === '23503' && (err as { table?: string }).table === 'duty_shifts') {
      throw conflict('У сотрудника есть смены в службе, из которой его убирают');
    }
    throw fromDbError(err) ?? err;
  }
}

export async function create(db: PoolClient, me: Principal, input: PersonInput): Promise<repo.Person> {
  checkRoles(input.roles);
  const memberships = input.memberships ?? [];
  checkServices(me, 'people.manage', memberships.map((m) => m.serviceId));
  if (memberships.length === 0 && serviceFilter(me, 'people.manage') !== null) throw forbidden();
  const id = await repo.insertPerson(db, me.orgId, input).catch((e) => Promise.reject(fromDbError(e) ?? e));
  await saveMemberships(db, me, id, memberships);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.created', objectType: 'person', objectId: id, details: {} });
  return (await repo.getPerson(db, id))!;
}

export async function update(db: PoolClient, me: Principal, id: string, input: PersonInput): Promise<repo.Person> {
  const current = await repo.getPerson(db, id);
  if (!current) throw notFound();
  checkServices(me, 'people.manage', current.memberships.map((m) => m.serviceId));
  checkRoles(input.roles);
  const { memberships, ...fields } = input;
  await repo.updatePerson(db, id, fields).catch((e) => Promise.reject(fromDbError(e) ?? e));
  if (memberships) {
    checkServices(me, 'people.manage', memberships.map((m) => m.serviceId));
    await saveMemberships(db, me, id, memberships);
  }
  const changed = Object.keys(input);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.updated', objectType: 'person', objectId: id, details: { changed } });
  return (await repo.getPerson(db, id))!;
}
