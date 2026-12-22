// План склейки домов: один физический дом, заведённый в учётной системе несколькими объектами.
// Чистые функции без базы: одинаково считают пробный прогон и настоящую склейку.
import { SERVICE_SECTION, houseTokens, inSections, isUnusedMark, normalizeAddress, settlementOf } from './address.ts';

export interface MergeCandidate {
  id: string;
  address: { text: string; settlement?: string | null; street?: string | null; number?: string | null };
  active: boolean;
  serviceId: string | null;
  openAccounts: number;
  tasks: number;
  createdAt: string;
  /** ЖЭУ объектов дома в учётной системе (по связям), без повторов. */
  units?: string[];
}

/** Почему группу нельзя склеить без человека. */
export type Dispute = 'services_differ' | 'settlements_differ' | 'units_differ';

export interface MergeGroup {
  key: string;
  into: MergeCandidate;
  from: MergeCandidate[];
  /** Участок главного дома после склейки. */
  serviceId: string | null;
  disputes: Dispute[];
  /** Сколько объектов группы помечены «не исп.» — для отчёта. */
  unused: number;
}

/** Служебный раздел учётной системы («Буфер», «Закрытые дома», «Мусор») в начале адреса. */
function inServiceSection(text: string): boolean {
  return text.split(',').slice(0, 2).some((part) => SERVICE_SECTION.test(normalizeAddress(part)));
}

/**
 * Главный дом группы: используемый, из своего раздела организации (own), со счетами, не из служебного раздела,
 * активный, с участком, с большим числом открытых счетов, с ЖЭУ в учётной системе, с задачами, старший.
 */
function rank(a: MergeCandidate, b: MergeCandidate, own: string[] | null): number {
  const score = (h: MergeCandidate) => [
    isUnusedMark(h.address.text) ? 0 : 1, own && inSections(h.address.text, own) ? 1 : 0,
    h.openAccounts > 0 ? 1 : 0, inServiceSection(h.address.text) ? 0 : 1, h.active ? 1 : 0, h.serviceId ? 1 : 0, h.openAccounts, h.units?.length ? 1 : 0, h.tasks,
  ];
  const sa = score(a);
  const sb = score(b);
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i]! - sa[i]!;
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function group(key: string, members: MergeCandidate[], own: string[] | null): MergeGroup {
  const sorted = [...members].sort((a, b) => rank(a, b, own));
  const into = sorted[0]!;
  const services = [...new Set(members.map((m) => m.serviceId).filter((s): s is string => Boolean(s)))];
  const places = new Set(members.map((m) => settlementOf(m.address)));
  const disputes: Dispute[] = [];
  if (services.length > 1) disputes.push('services_differ');
  if (places.size > 1) disputes.push('settlements_differ');
  // ЖЭУ из учётной системы сверяются только у используемых объектов: у «не исп.» он бывает старым.
  // Если у группы есть свои объекты (Район 1 и 4 у ИРКЦ), сверяется только их ЖЭУ: чужие разделы его не задают.
  const used = members.filter((m) => !isUnusedMark(m.address.text));
  const mine = own ? used.filter((m) => inSections(m.address.text, own)) : [];
  const units = new Set((mine.length > 0 ? mine : used).flatMap((m) => m.units ?? []));
  if (units.size > 1) disputes.push('units_differ');
  return {
    key, into, from: sorted.slice(1), disputes,
    serviceId: into.serviceId ?? (services.length === 1 ? services[0]! : null),
    unused: members.filter((m) => isUnusedMark(m.address.text)).length,
  };
}

/**
 * Группы одного физического дома: одинаковые слова дома (улица и номер с корпусом и литерой),
 * посчитанные заново из адреса, а не из сохранённых слов (они могли устареть).
 */
export function planMerges(houses: MergeCandidate[], own: string[] | null = null): MergeGroup[] {
  const byKey = new Map<string, MergeCandidate[]>();
  for (const h of houses) {
    const tokens = houseTokens(h.address);
    if (tokens.length === 0) continue;
    const key = tokens.join(' ');
    byKey.set(key, [...(byKey.get(key) ?? []), h]);
  }
  return [...byKey.entries()]
    .filter(([, m]) => m.length > 1)
    .map(([key, m]) => group(key, m, own))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export interface PlanSummary {
  housesBefore: number;
  housesAfter: number;
  groups: number;
  safeGroups: number;
  disputedGroups: number;
  housesMerged: number;
  tasksMoved: number;
}

/** Числа «было → станет»; склеиваются только группы без спора, если не сказано иначе. */
export function summarize(houses: MergeCandidate[], groups: MergeGroup[], withDisputed = false): PlanSummary {
  const chosen = groups.filter((g) => withDisputed || g.disputes.length === 0);
  const merged = chosen.reduce((n, g) => n + g.from.length, 0);
  return {
    housesBefore: houses.length,
    housesAfter: houses.length - merged,
    groups: groups.length,
    safeGroups: groups.filter((g) => g.disputes.length === 0).length,
    disputedGroups: groups.filter((g) => g.disputes.length > 0).length,
    housesMerged: merged,
    tasksMoved: chosen.reduce((n, g) => n + g.from.reduce((k, h) => k + h.tasks, 0), 0),
  };
}
