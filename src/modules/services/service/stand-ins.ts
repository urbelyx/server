// Назначение заместителей и поручение приёмки (решения владельца 23.12, договор 0.36.0).
import type { PoolClient } from 'pg';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { allowsService, scopeOf, type Principal, type StandInKind } from '../../rights/index.ts';
import * as repo from '../repo/stand-ins.ts';
import { dutyChain } from './responsible.ts';
import { getVisible } from './services.ts';

export interface StandInInput {
  personId: string;
  kind: StandInKind;
  startsAt?: string;
  endsAt?: string;
  reason: string;
}

/** Запас на медленную связь: начало «сейчас» с телефона не считается прошлым. */
const LATE = 5 * 60_000;
const ownRights = () => new HttpError(403, 'own_rights', 'Свои полномочия менять нельзя');

function reasonOf(raw: string): string {
  const reason = raw.trim();
  if (!reason) throw badRequest('Укажите основание');
  return reason;
}

/** Ответственный (охват org) или начальник именно этой службы. Возвращает, ответственный ли это. */
function ensureManages(me: Principal, serviceId: string): boolean {
  if (scopeOf(me, 'standins.manage') === 'org') return true;
  const chief = me.memberships.some((m) => m.serviceId === serviceId && m.position === 'chief');
  if (!chief || !allowsService(me, 'standins.manage', serviceId)) throw forbidden();
  return false;
}

export async function list(db: PoolClient, me: Principal, serviceId: string) {
  await getVisible(db, me, serviceId);
  return { items: await repo.listStandIns(db, serviceId) };
}

export async function order(db: PoolClient, me: Principal, serviceId: string) {
  await getVisible(db, me, serviceId);
  return { items: await repo.deputyOrder(db, serviceId) };
}

function period(s: StandInInput): { startsAt: string; endsAt: string | null } {
  const now = Date.now();
  const start = s.startsAt ? Date.parse(s.startsAt) : now;
  if (start < now - LATE) throw badRequest('Назначить задним числом нельзя');
  const end = s.endsAt ? Date.parse(s.endsAt) : null;
  if (end !== null && end <= Math.max(start, now)) throw badRequest('Срок должен закончиться позже начала');
  return { startsAt: new Date(start).toISOString(), endsAt: end === null ? null : new Date(end).toISOString() };
}

/** Кого можно назначить: сотрудник службы, для приёмки — мастер; начальник — только из утверждённого списка и на срок. */
async function checkPerson(db: PoolClient, serviceId: string, s: StandInInput, full: boolean): Promise<repo.Member> {
  const member = (await repo.membersOf(db, serviceId)).find((m) => m.personId === s.personId);
  if (!member) throw conflict('Сотрудник не состоит в этой службе или неактивен', 'not_in_service');
  if (s.kind === 'acceptance' && member.position !== 'master') throw conflict('Приёмку поручают мастеру этой службы', 'not_master');
  if (s.kind === 'deputy' && member.position === 'chief') throw conflict('Начальник службы не может быть своим заместителем', 'is_chief');
  if (full) return member;
  if (s.kind !== 'deputy') throw forbidden();
  if (!s.endsAt) throw new HttpError(400, 'end_required', 'Укажите, до какого числа назначен заместитель');
  if (!(await repo.deputyOrder(db, serviceId)).some((c) => c.personId === s.personId)) {
    throw new HttpError(403, 'not_in_order', 'Заместителя можно выбрать только из утверждённого списка службы');
  }
  return member;
}

export async function create(db: PoolClient, me: Principal, serviceId: string, input: StandInInput): Promise<repo.StandIn> {
  await getVisible(db, me, serviceId);
  const full = ensureManages(me, serviceId);
  if (input.personId === me.userId) throw ownRights();
  const reason = reasonOf(input.reason);
  await repo.lockService(db, serviceId);
  const member = await checkPerson(db, serviceId, input, full);
  const row = { serviceId, personId: input.personId, kind: input.kind, ...period(input), reason };
  if (await repo.overlaps(db, row)) throw conflict('Такое назначение на этот срок уже есть', 'already_assigned');
  const now = new Date().toISOString();
  const held = (await repo.standInsAt(db, serviceId, now)).filter((s) => s.personId === input.personId).map((s) => s.kind);
  const id = await repo.insertStandIn(db, me.orgId, me.userId, row);
  const before = { roles: member.roles, position: member.position, standIns: held };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'standins.created', objectType: 'stand_in', objectId: id, details: { ...row, before } });
  return (await repo.getStandIn(db, id))!;
}

export async function end(db: PoolClient, me: Principal, serviceId: string, id: string, raw: string): Promise<repo.StandIn> {
  await getVisible(db, me, serviceId);
  const full = ensureManages(me, serviceId);
  const reason = reasonOf(raw);
  await repo.lockService(db, serviceId);
  const s = await repo.getStandIn(db, id);
  if (!s || s.serviceId !== serviceId) throw notFound();
  if (!full && (s.kind !== 'deputy' || !s.endsAt)) throw forbidden();
  if (s.state === 'ended') throw conflict('Это замещение уже закончилось', 'already_ended');
  await repo.endStandIn(db, id, me.userId, reason);
  const details = { serviceId, personId: s.personId, kind: s.kind, startsAt: s.startsAt, endsAt: s.endsAt, reason };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'standins.ended', objectType: 'stand_in', objectId: id, details });
  return (await repo.getStandIn(db, id))!;
}

/** Утвердить порядок замещения. Себя в список не ставит и своё место в нём не меняет никто. */
export async function setOrder(db: PoolClient, me: Principal, serviceId: string, personIds: string[], raw: string) {
  await getVisible(db, me, serviceId);
  if (!ensureManages(me, serviceId)) throw forbidden();
  const reason = reasonOf(raw);
  await repo.lockService(db, serviceId);
  const before = (await repo.deputyOrder(db, serviceId)).map((c) => c.personId);
  if (personIds.includes(me.userId)) throw ownRights();
  const members = new Map((await repo.membersOf(db, serviceId)).map((m) => [m.personId, m.position]));
  if (personIds.some((id) => !members.has(id))) throw conflict('В списке есть сотрудник не из этой службы', 'not_in_service');
  if (personIds.some((id) => members.get(id) === 'chief')) throw conflict('Начальник службы не может быть своим заместителем', 'is_chief');
  await repo.replaceOrder(db, me.orgId, serviceId, personIds);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'standins.order', objectType: 'service', objectId: serviceId, details: { before, after: personIds, reason } });
  return { items: await repo.deputyOrder(db, serviceId) };
}

/** Основание права на приёмку — в журнал решения: начальник, заместитель или поручение. */
export async function acceptedAs(db: PoolClient, me: Principal, serviceId: string): Promise<string> {
  const chain = await dutyChain(db, serviceId);
  if (chain.chiefs.some((p) => p.personId === me.userId)) return 'chief';
  const deputy = chain.deputies.find((p) => p.personId === me.userId);
  if (deputy) return deputy.automatic ? 'deputy_by_order' : 'deputy';
  return 'acceptance';
}
