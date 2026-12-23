// Кто сейчас отвечает за службу: начальник, заместители, кто принимает работу (решения владельца 23.12).
import type { PoolClient } from 'pg';
import type { Queryable } from '../../../db/pool.ts';
import { hasPermission, type Principal, type StandInKind } from '../../rights/index.ts';
import { absentAt, type AbsenceKind } from '../repo/absences.ts';
import * as repo from '../repo/stand-ins.ts';
import { getVisible } from './services.ts';

export interface ResponsiblePerson {
  personId: string;
  personName: string;
  available: boolean;
  /** Почему недоступен: вид отсутствия или offline. Пустой график смен недоступностью не считается. */
  reason: AbsenceKind | 'offline' | null;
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
export async function dutyChain(db: Queryable, serviceId: string, at = new Date().toISOString()): Promise<DutyChain> {
  const members = await repo.membersOf(db, serviceId);
  const named = await repo.standInsAt(db, serviceId, at);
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

/** Замещения человека сейчас — вместе с ролями это его права (вход, http/authenticate.ts). */
export async function standInsOf(db: Queryable, personId: string): Promise<{ serviceId: string; kind: StandInKind }[]> {
  const rows = await repo.dutiesOf(db, personId, new Date().toISOString());
  const result: { serviceId: string; kind: StandInKind }[] = [];
  for (const r of rows) {
    if (r.kind) result.push({ serviceId: r.serviceId, kind: r.kind });
    else if ((await dutyChain(db, r.serviceId)).deputies.some((p) => p.automatic && p.personId === personId)) {
      result.push({ serviceId: r.serviceId, kind: 'deputy' });
    }
  }
  return result;
}

/** Дежурные диспетчеры; смена не заполнена — все доступные, onDuty: false. */
export async function dispatchersAt(db: Queryable, at = new Date().toISOString()): Promise<{ personIds: string[]; onDuty: boolean }> {
  const all = await repo.dispatchers(db, at);
  const absent = await absentAt(db, all.map((d) => d.personId), at);
  const free = all.filter((d) => !absent.has(d.personId));
  const duty = free.filter((d) => d.onDuty);
  return { personIds: (duty.length ? duty : free).map((d) => d.personId), onDuty: duty.length > 0 };
}

export async function responsible(db: PoolClient, me: Principal, serviceId: string): Promise<DutyChain> {
  await getVisible(db, me, serviceId);
  return dutyChain(db, serviceId);
}
