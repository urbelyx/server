// Отключение наружу: даты, места, обращения и что вошедший может с ним сделать.
import type { Queryable } from '../../../db/pool.ts';
import { outageTaskCounts } from '../../tasks/index.ts';
import type { Principal } from '../../rights/index.ts';
import type { OutageFull } from '../repo/outages.ts';
import { rightsOf, type Allowed } from './access.ts';
import { startOf } from './places.ts';

const person = (personId: string | null, name: string | null, at: Date | null) => (at ? { personId, name, at } : null);
export const started = (o: OutageFull, now = new Date()) => startOf(o) <= now;
export const isOverdue = (o: Pick<OutageFull, 'state' | 'plannedEndAt'>, now = new Date()) =>
  o.state === 'confirmed' && o.plannedEndAt !== null && o.plannedEndAt < now;

function can(o: OutageFull, allowed: Allowed) {
  const open = o.state === 'draft' || o.state === 'confirmed';
  const [register, confirm, close] = [allowed('outages.register', o), allowed('outages.confirm', o), allowed('outages.close', o)];
  return {
    edit: register && o.state === 'draft',
    supplement: register && open,
    confirm: confirm && (o.state === 'draft' || (o.state === 'confirmed' && o.places.some((p) => !p.confirmedAt))),
    terms: confirm && o.state === 'confirmed',
    restore: close && o.state === 'confirmed' && started(o),
    cancel: confirm && open,
  };
}

function toOutage(o: OutageFull, allowed: Allowed, reports: { check: number; linked: number }) {
  return {
    id: o.id, version: o.version, resource: o.resource, kind: o.kind, state: o.state, reason: o.reason,
    source: { kind: o.sourceKind, note: o.sourceNote }, serviceId: o.serviceId, serviceName: o.serviceName,
    plannedStartAt: o.plannedStartAt, actualStartAt: o.actualStartAt, plannedEndAt: o.plannedEndAt, actualEndAt: o.actualEndAt,
    active: o.state === 'confirmed' && started(o), overdue: isOverdue(o),
    places: o.places.map((p) => ({
      id: p.id, houseId: p.houseId, addressText: p.addressText, part: p.part, name: p.name,
      confirmed: p.confirmedAt !== null, restoredAt: p.restoredAt,
    })),
    reports,
    registered: person(o.registeredBy, o.registeredName, o.registeredAt),
    confirmed: person(o.confirmedBy, o.confirmedName, o.confirmedAt),
    finished: person(o.finishedBy, o.finishedName, o.finishedAt),
    cancelReason: o.cancelReason, noticeId: o.noticeId, can: can(o, allowed),
  };
}

export type OutageView = ReturnType<typeof toOutage>;

export async function viewsOf(db: Queryable, me: Principal, list: OutageFull[]): Promise<OutageView[]> {
  if (!list.length) return [];
  const allowed = await rightsOf(db, me);
  const counts = await outageTaskCounts(db, list.map((o) => o.id));
  return list.map((o) => toOutage(o, allowed, counts.get(o.id) ?? { check: 0, linked: 0 }));
}
