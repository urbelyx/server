// Что сейчас происходит по адресу. Только чтение: обращения не объединяются, правила вызовов этого не знают.
import type { PoolClient } from 'pg';
import { notFound } from '../../../http/errors.ts';
import { houseExists, housesAtAddress, houseStanding } from '../../houses/index.ts';
import { outagesAtHouse } from '../../outages/index.ts';
import { getPartner } from '../../partners/index.ts';
import { serviceFilter, type Principal } from '../../rights/index.ts';
import { absentNow } from '../../services/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { canView, openTasksAt, todayAt, type TaskAtHouse } from '../../tasks/index.ts';

const LIMIT = 200;

/** Чья ещё работа ждёт исполнителя: сданная ждёт начальника, и отсутствие исполнителя ей не мешает. */
const waitsFor = (t: TaskAtHouse) => (t.status === 'assigned' || t.status === 'in_progress' ? t.assigneeId : null);

/** Наружу — только названные поля. Квартира, слова жителя и имя исполнителя — лишь у заявки, которая человеку и так видна. */
function shown(me: Principal, t: TaskAtHouse, away: { has(id: string): boolean }) {
  const visible = canView(me, t);
  return {
    id: t.id, number: t.number, visible, title: visible ? t.title : t.briefDetail ? `${t.briefTitle}: ${t.briefDetail}` : t.briefTitle,
    premise: visible ? t.premise : null, entrance: visible ? t.entrance : null, serviceId: t.serviceId, serviceName: t.serviceName,
    status: t.status, assigned: t.assigneeId !== null, assigneeName: visible ? t.assigneeName : null, away: away.has(waitsFor(t) ?? ''),
    startedAt: t.startedAt, receivedAt: t.receivedAt, emergency: t.emergency, emergencyConfirmed: t.emergencyConfirmed,
  };
}

/**
 * Заявки адреса. Чужие службы видит тот, чей это дом, и тот, у кого здесь своя открытая заявка: аварийная и ЖЭУ должны знать друг
 * о друге (требование владельца 25.12). У остальных служб дом посторонний, им — только их заявки.
 */
async function tasksFor(db: PoolClient, me: Principal, houses: { id: string; serviceId: string | null }[]) {
  const ids = houses.map((h) => h.id);
  const services = serviceFilter(me, 'tasks.view');
  if (services === null) return { complete: true, ...(await openTasksAt(db, ids, null, LIMIT)) };
  const own = await openTasksAt(db, ids, { services, personId: me.userId }, LIMIT);
  const concerned = houses.some((h) => h.serviceId !== null && services.includes(h.serviceId)) || own.rows.some((t) => services.includes(t.serviceId));
  return concerned ? { complete: true, ...(await openTasksAt(db, ids, null, LIMIT)) } : { complete: false, ...own };
}

export async function houseNow(db: PoolClient, me: Principal, houseId: string) {
  if (!(await houseExists(db, houseId))) throw notFound();
  const houses = await housesAtAddress(db, houseId);
  const ids = houses.map((h) => h.id);
  const { complete, total, rows } = await tasksFor(db, me, houses);
  const away = await absentNow(db, [...new Set(rows.flatMap((t) => waitsFor(t) ?? []))]);
  const standing = await houseStanding(db, houseId);
  const partner = standing.kind === 'foreign' && standing.partnerId ? await getPartner(db, standing.partnerId) : null;
  return {
    complete, owner: { kind: standing.kind, partnerTitle: partner?.title ?? null },
    outages: await outagesAtHouse(db, me, ids), tasks: rows.map((t) => shown(me, t, away)), total,
    today: complete ? await todayAt(db, ids, (await getOrgSettings(db)).botHours.timezone) : null,
  };
}
