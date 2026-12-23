// Чей дом по записям адреса — без базы (решения владельца 23.12.2026).
import type { AddressRecord } from '../repo/standing.ts';
import { inSections, isUnusedMark, SERVICE_SECTION, sectionOf, sectionPatterns, settlementOf } from './address.ts';

export interface RecordStanding {
  kind: 'own' | 'foreign' | 'unclear';
  /** Своя действующая запись рядом с действующей записью другой организации — решает только человек. */
  conflict: boolean;
  /** Участок своего дома. */
  serviceId: string | null;
  /** Участок своих записей, даже если дом спорный: пригодится, когда диспетчер решит «наш». */
  ownServiceId: string | null;
  partnerId: string | null;
}

export interface SectionRules {
  own: string[];
  ignored: string[];
  partners: { id: string; sections: string[] }[];
}

const none = { conflict: false, serviceId: null, ownServiceId: null, partnerId: null };
const UNCLEAR: RecordStanding = { kind: 'unclear', ...none };
const CONFLICT: RecordStanding = { ...UNCLEAR, conflict: true };

const used = (r: AddressRecord) => r.active && !isUnusedMark(r.address.text);
/** Действующая запись: используется и есть открытые счета (если счета вообще загружены). */
const live = (r: AddressRecord) => used(r) && r.openAccounts !== 0;

/** Организация, которой принадлежат записи; undefined — их несколько. */
function partnerOf(records: AddressRecord[], partners: SectionRules['partners']): string | null | undefined {
  const ids = new Set<string>();
  for (const p of partners) {
    if (p.sections.length > 0 && records.some((r) => inSections(r.address.text, sectionPatterns(p.sections)))) ids.add(p.id);
  }
  return ids.size > 1 ? undefined : ([...ids][0] ?? null);
}

export function standingOf(all: AddressRecord[], rules: SectionRules): RecordStanding {
  const skip = sectionPatterns(rules.ignored);
  const records = all.filter((r) => !SERVICE_SECTION.test(sectionOf(r.address.text)) && !(skip.length > 0 && inSections(r.address.text, skip)));
  if (records.length === 0) return UNCLEAR;
  const place = settlementOf(records[0]!.houseAddress);
  const here = (r: AddressRecord) => r.self || settlementOf(r.address) === place;
  const own = sectionPatterns(rules.own);
  const mine = records.filter((r) => inSections(r.address.text, own));
  const others = records.filter((r) => !mine.includes(r) && here(r));
  const mineHere = mine.filter((r) => used(r) && here(r));
  if (mineHere.length > 0) {
    const self = mineHere.find((r) => r.self);
    const areas = [...new Set(mineHere.flatMap((r) => r.serviceId ?? []))];
    // Участок самой записи, иначе единственный у своих записей адреса; разные — участок не подтверждён, но дом всё равно наш.
    const ownServiceId = self?.serviceId ?? (areas.length === 1 ? areas[0]! : null);
    if (others.some(live)) return { ...CONFLICT, ownServiceId };
    return { ...none, kind: 'own', serviceId: ownServiceId, ownServiceId };
  }
  // Своя запись есть, но не используется либо населённый пункт указан только у одной из записей — решает человек.
  const doubtful = mine.some((r) => {
    const other = settlementOf(r.address);
    return other === place || !other || !place;
  });
  if (doubtful) return UNCLEAR;
  const acting = others.filter(live);
  const partnerId = partnerOf(acting.length > 0 ? acting : others, rules.partners);
  // Две чужие организации спорят между собой: не наш дом, но чей — неизвестно.
  return partnerId === undefined ? UNCLEAR : { ...none, kind: 'foreign', partnerId };
}
