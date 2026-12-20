// Сутки прибора для людей: записи с отметкой, пропуски внутри перечитанного окна, решения инженера.
import type { PoolClient } from 'pg';
import { badRequest, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getDayRow, insertDecision, listDayRows, systemsOf, type DayRow } from '../repo/days.ts';
import { getMeter } from '../repo/meters.ts';
import { nextDay } from './plan.ts';

const MAX_DAYS = 400;

/** Отметка суток: решение инженера важнее; без решения — полные или неполные. Ноль — значение, не пропуск. */
export function statusOf(r: Pick<DayRow, 'complete' | 'decision'>): 'ok' | 'incomplete' | 'excluded' | 'corrected' {
  if (r.decision?.action === 'exclude') return 'excluded';
  if (r.decision?.action === 'correct') return 'corrected';
  return r.complete ? 'ok' : 'incomplete';
}

export const dayView = (r: DayRow) => ({
  id: r.id, day: r.day, system: r.system, status: statusOf(r), common: r.common, raw: r.raw,
  receivedAt: r.receivedAt, revisions: r.revisions, decision: r.decision,
});

const missing = (day: string, system: number) => ({
  id: null, day, system, status: 'missing' as const, common: null, raw: null, receivedAt: null, revisions: 0, decision: null,
});

/** Строки за период: пропуск — только внутри окна, которое подключение перечитало (иначе «не знаем», строки нет). */
export async function listDays(db: PoolClient, meterId: string, from: string, to: string) {
  const meter = await getMeter(db, meterId);
  if (!meter) throw notFound();
  if (from > to || (Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS) throw badRequest('Период: from не позже to, не больше 400 суток');
  const rows = await listDayRows(db, meterId, from, to);
  const systems = await systemsOf(db, meterId);
  const have = new Set(rows.map((r) => `${r.day}:${r.system}`));
  const items: object[] = [];
  for (let day = from; day <= to; day = nextDay(day)) {
    for (const system of systems) {
      const row = rows.find((r) => r.day === day && r.system === system);
      if (row) items.push(dayView(row));
      else if (!have.has(`${day}:${system}`) && meter.checkedFrom && meter.checkedTo && day >= meter.checkedFrom && day <= meter.checkedTo) {
        items.push(missing(day, system));
      }
    }
  }
  return { meterId, from, to, items };
}

type DecisionBody = { action: 'exclude' | 'include' | 'correct'; reason: string; common?: Record<string, unknown> };

/** Решение инженера: исходные значения не меняются, решение и автор — в истории и журнале. */
export async function decideDay(db: PoolClient, me: Principal, dayId: string, b: DecisionBody) {
  const day = await getDayRow(db, dayId);
  if (!day) throw notFound();
  if (b.action === 'correct' && !b.common) throw badRequest('Для исправления нужны значения common');
  const common = b.action === 'correct' ? b.common! : null;
  await insertDecision(db, me.orgId, { dayId, action: b.action, reason: b.reason, common, by: me.userId });
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'metering.day_decided', objectType: 'meter_day', objectId: dayId,
    details: { meterId: day.meterId, day: day.day, system: day.system, decision: b.action } });
  return dayView((await getDayRow(db, dayId))!);
}
