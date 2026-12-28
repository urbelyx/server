// Чей дом по записям адреса — без базы (решения владельца 23.12.2026).
import type { AddressRecord } from '../repo/standing.ts';
import { inSections, isUnusedMark, SERVICE_SECTION, sectionOf, sectionPatterns, settlementOf } from './address.ts';

export interface RecordStanding {
  kind: 'own' | 'foreign' | 'unclear';
  /** Своя действующая запись рядом с действующей записью другой УПРАВЛЯЮЩЕЙ организации — решает только человек. */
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
  partners: { id: string; kinds: string[]; sections: string[] }[];
}

const none = { conflict: false, serviceId: null, ownServiceId: null, partnerId: null };
const UNCLEAR: RecordStanding = { kind: 'unclear', ...none };
const CONFLICT: RecordStanding = { ...UNCLEAR, conflict: true };

const used = (r: AddressRecord) => r.active && !isUnusedMark(r.address.text);
/** Действующая запись: используется и есть открытые счета (если счета вообще загружены). */
export const isLive = (r: AddressRecord) => used(r) && r.openAccounts !== 0;

/** Организация из справочника, чей это раздел учётной системы. */
export const partnerOf = <P extends { sections: string[] }>(r: AddressRecord, partners: P[]): P | null =>
  partners.find((p) => p.sections.length > 0 && inSections(r.address.text, sectionPatterns(p.sections))) ?? null;

/** Служебный раздел или раздел, который о принадлежности дома не говорит. */
export function isService(r: AddressRecord, ignored: string[]): boolean {
  return SERVICE_SECTION.test(sectionOf(r.address.text)) || (ignored.length > 0 && inSections(r.address.text, sectionPatterns(ignored)));
}

/**
 * Управляющие организации среди записей. Поставщики ресурсов, расчётные и организации без подтверждённой функции
 * не считаются: несколько организаций у одного дома — обычное дело (владелец 23.12.2026).
 */
function managers(records: AddressRecord[], partners: SectionRules['partners']): string[] {
  return [...new Set(records.map((r) => partnerOf(r, partners)).filter((p) => p?.kinds.includes('management')).map((p) => p!.id))];
}

export function standingOf(all: AddressRecord[], rules: SectionRules): RecordStanding {
  const records = all.filter((r) => !isService(r, rules.ignored));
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
    if (managers(others.filter(isLive), rules.partners).length > 0) return { ...CONFLICT, ownServiceId };
    return { ...none, kind: 'own', serviceId: ownServiceId, ownServiceId };
  }
  // Своя запись есть, но не используется либо населённый пункт указан только у одной из записей — решает человек.
  const doubtful = mine.some((r) => {
    const other = settlementOf(r.address);
    return other === place || !other || !place;
  });
  if (doubtful) return UNCLEAR;
  const acting = others.filter(isLive);
  const who = managers(acting.length > 0 ? acting : others, rules.partners);
  if (who.length > 1) return UNCLEAR;
  // Функция управления ни у кого не подтверждена: дом точно не наш, а чей именно — неизвестно.
  return { ...none, kind: 'foreign', partnerId: who[0] ?? null };
}
