// Решение по молчанию приборов одного подключения: что открыть, обновить и закрыть. Без базы — проверяется отдельно.
import type { OutageRow, Silence } from '../repo/outages.ts';
import type { MeteringSettings } from '../repo/settings.ts';

export interface OutagePlan {
  open: { meterId: string; startedDay: string; missingDays: number }[];
  update: { id: string; missingDays: number }[];
  close: { id: string; endedDay: string }[];
  mass: { open?: { startedDay: string; meters: number; missingDays: number }; update?: { id: string; meters: number; missingDays: number }; close?: { id: string; endedDay: string } };
}

/** Следующие сутки после даты ГГГГ-ММ-ДД. */
export function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const startOf = (s: Silence) => (s.lastDay && s.lastDay >= s.checkedFrom ? nextDay(s.lastDay) : s.checkedFrom);

/**
 * Прибор молчит, если до конца перечитанного окна нет записей `outageDays` суток подряд.
 * Молчат сразу многие (не меньше трёх и не меньше доли `massShare` приборов) — общий сбой связи или облака:
 * одно общее событие, новых событий по приборам нет. Событие прибора закрывается, когда пришли сутки после его начала.
 */
export function planOutages(silences: Silence[], open: OutageRow[], s: MeteringSettings): OutagePlan {
  const silent = silences.filter((x) => x.silentDays >= s.outageDays);
  const isMass = silent.length >= 3 && silent.length / Math.max(silences.length, 1) >= s.massShare;
  const plan: OutagePlan = { open: [], update: [], close: [], mass: {} };
  const bySilence = new Map(silences.map((x) => [x.meterId, x]));
  const openSingle = new Map(open.filter((o) => o.kind === 'single').map((o) => [o.meterId!, o]));
  for (const o of openSingle.values()) {
    const x = bySilence.get(o.meterId!);
    if (x?.lastDay && x.lastDay >= o.startedDay) plan.close.push({ id: o.id, endedDay: x.lastDay });
    else if (x && x.silentDays !== o.missingDays) plan.update.push({ id: o.id, missingDays: x.silentDays });
  }
  if (!isMass) {
    for (const x of silent) {
      if (!openSingle.has(x.meterId)) plan.open.push({ meterId: x.meterId, startedDay: startOf(x), missingDays: x.silentDays });
    }
  }
  plan.mass = massPlan(silent, open.find((o) => o.kind === 'mass'), isMass, silences);
  return plan;
}

function massPlan(silent: Silence[], current: OutageRow | undefined, isMass: boolean, all: Silence[]): OutagePlan['mass'] {
  const missingDays = Math.max(0, ...silent.map((x) => x.silentDays));
  if (isMass && !current) {
    const startedDay = silent.map(startOf).sort()[0]!;
    return { open: { startedDay, meters: silent.length, missingDays } };
  }
  if (isMass && current) return { update: { id: current.id, meters: silent.length, missingDays } };
  if (current) {
    const endedDay = all.map((x) => x.checkedTo).sort().pop() ?? current.startedDay;
    return { close: { id: current.id, endedDay } };
  }
  return {};
}
