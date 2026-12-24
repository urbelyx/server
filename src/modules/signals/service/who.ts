// Кто сейчас получает сигнал: роль из порядка → люди. Отпуск, больничный, «не на связи» исключают человека;
// пустой график начальника отсутствием не считается (правила — modules/services, responsible.ts).
import type { PoolClient } from 'pg';
import { peopleWithRole, staffOfService } from '../../people/index.ts';
import { absentNow, dispatchersAt, dutyChain, getDefaultService, type ResponsiblePerson } from '../../services/index.ts';
import type { SignalKind, SignalTarget } from '../../settings/index.ts';
import type { Reason, Recipient } from '../repo/recipients.ts';
import { onShift, personFree } from '../repo/shifts.ts';

export interface About {
  kind: SignalKind;
  serviceIds: string[];
  /** Названные прямо. */
  personIds: string[];
  /** Только у приёмки и разбора отчёта. Кто делал работу или писал отчёт: свою работу никто не принимает, даже если заявку потом передали другому. */
  authorIds: string[];
  at: Date;
}

/** Передача аварийной заявки не ждёт утра, как и сама авария. */
export const wakes = (kind: SignalKind, urgent: boolean): boolean => urgent && (kind === 'transfer_request' || kind === 'transfer_dispute');

export interface Found {
  people: Recipient[];
  /** Дежурного диспетчера не было, хотя порядок его требует. */
  noDuty: boolean;
}

const free = (list: ResponsiblePerson[]) => list.filter((p) => p.available).map((p) => p.personId);

async function present(db: PoolClient, ids: string[], at: Date): Promise<string[]> {
  const absent = await absentNow(db, ids, at.toISOString());
  return ids.filter((id) => !absent.has(id));
}

async function leadOf(db: PoolClient, serviceId: string, at: Date): Promise<string[]> {
  const c = await dutyChain(db, serviceId, at.toISOString());
  const chiefs = free(c.chiefs);
  return chiefs.length ? chiefs : free(c.deputies).slice(0, 1);
}

async function inService(db: PoolClient, target: SignalTarget, serviceId: string, about: About): Promise<string[]> {
  if (target === 'service_lead') return leadOf(db, serviceId, about.at);
  if (target === 'master') {
    const staff = await staffOfService(db, serviceId);
    const masters = await present(db, staff.filter((p) => p.position === 'master').map((p) => p.id), about.at);
    return masters.length ? masters : leadOf(db, serviceId, about.at);
  }
  const c = await dutyChain(db, serviceId, about.at.toISOString());
  if (target === 'acceptor') return free(c.acceptors);
  return free(target === 'chief' ? c.chiefs : c.deputies);
}

async function allDispatchers(db: PoolClient, at: Date): Promise<string[]> {
  return present(db, (await peopleWithRole(db, 'dispatcher')).map((p) => p.id), at);
}

/** Названные прямо: работника по его отчёту беспокоят только в его смену, остальных — если не отсутствуют. */
async function named(db: PoolClient, about: About): Promise<string[]> {
  if (about.kind !== 'report_confirm') return present(db, about.personIds, about.at);
  const ids = [];
  for (const id of about.personIds) if (await personFree(db, id, about.at)) ids.push(id);
  return ids;
}

async function resolveOne(db: PoolClient, target: SignalTarget, about: About): Promise<{ ids: string[]; noDuty?: boolean }> {
  switch (target) {
    case 'duty_dispatcher': {
      const d = await dispatchersAt(db, about.at.toISOString());
      return { ids: d.personIds, noDuty: !d.onDuty };
    }
    case 'all_dispatchers':
      return { ids: await allDispatchers(db, about.at) };
    case 'dispatch_lead': {
      const service = await getDefaultService(db);
      return { ids: service ? await leadOf(db, service.id, about.at) : [] };
    }
    case 'director':
      return { ids: await present(db, (await peopleWithRole(db, 'director')).map((p) => p.id), about.at) };
    case 'person':
      return { ids: await named(db, about) };
    default: {
      const lists = [];
      for (const id of about.serviceIds) lists.push(...(await inService(db, target, id, about)));
      return { ids: lists };
    }
  }
}

const unique = (list: Recipient[]): Recipient[] => [...new Map(list.toReversed().map((r) => [r.personId, r])).values()].reverse();

/** Доступные люди ступени. onShiftOnly — нерабочее время: только те, кто сейчас на смене. */
export async function find(db: PoolClient, targets: SignalTarget[], about: About, onShiftOnly: boolean): Promise<Found> {
  const people: Recipient[] = [];
  let noDuty = false;
  for (const target of targets) {
    const r = await resolveOne(db, target, about);
    noDuty ||= r.noDuty ?? false;
    // Автору решать нечего, на какой бы ступени он ни стоял: не осталось никого — сигнал пойдёт тем, кто оформит замещение.
    people.push(...r.ids.filter((id) => !about.authorIds.includes(id)).map((personId) => ({ personId, reason: target as Reason })));
  }
  const list = unique(people);
  if (!onShiftOnly) return { people: list, noDuty };
  const working = await onShift(db, list.map((p) => p.personId), about.at);
  return { people: list.filter((p) => working.has(p.personId)), noDuty };
}

/** Кто оформляет замещение: ответственный за сотрудников, а пока его нет — администратор. */
async function organizers(db: PoolClient): Promise<string[]> {
  const list = await peopleWithRole(db, 'personnel');
  return (list.length ? list : await peopleWithRole(db, 'admin')).map((p) => p.id);
}

const NEEDS_ACCEPTOR: SignalKind[] = ['review', 'report_review'];

/**
 * Недоступны все, кого предусматривает порядок. Сигнал не теряется: он идёт всем ответственным независимо от графика
 * и отсутствий. Принять работу некому — ещё и ответственному за сотрудников: замещение оформляет он.
 */
export async function reserve(db: PoolClient, about: About): Promise<Recipient[]> {
  const ids: string[] = [];
  const review = NEEDS_ACCEPTOR.includes(about.kind);
  if (review) ids.push(...(await organizers(db)));
  else for (const role of ['dispatcher', 'director']) ids.push(...(await peopleWithRole(db, role)).map((p) => p.id));
  // Отчёт решать некому: проверку организует диспетчер, хотя сам не принимает.
  if (about.kind === 'report_review') ids.push(...(await dispatchersAt(db, about.at.toISOString())).personIds);
  ids.push(...about.personIds);
  for (const id of about.serviceIds) {
    const c = await dutyChain(db, id, about.at.toISOString());
    ids.push(...[...c.chiefs, ...c.deputies].map((p) => p.personId));
  }
  return [...new Set(ids)].filter((id) => !about.authorIds.includes(id)).map((personId) => ({ personId, reason: 'reserve' }));
}
