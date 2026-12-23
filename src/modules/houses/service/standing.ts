// Чей дом: свой, другой организации или неясно (решение владельца 23.12.2026).
// Смотрим на весь адрес, а не на одну запись: звонок бывает записан на чужой объект дома, который обслуживаем мы.
import type { Queryable } from '../../../db/pool.ts';
import { ownSections } from '../repo/scope.ts';
import { recordsAtAddress, type AddressRecord } from '../repo/standing.ts';
import { serviceOfHouse } from '../repo/services.ts';
import { inSections, isUnusedMark, sectionPatterns, settlementOf } from './address.ts';

export interface HouseStanding {
  kind: 'own' | 'foreign' | 'unclear';
  /** Участок своего дома; у чужого и неясного — всегда null, даже если участок указан в карточке. */
  serviceId: string | null;
}

const UNCLEAR: HouseStanding = { kind: 'unclear', serviceId: null };

/** Решение по записям адреса, без базы. own — образцы своих разделов. */
export function standingOf(records: AddressRecord[], own: string[]): HouseStanding {
  if (records.length === 0) return UNCLEAR;
  const mine = records.filter((r) => inSections(r.address.text, own));
  const usable = mine.filter((r) => r.active && !isUnusedMark(r.address.text));
  const self = usable.find((r) => r.self);
  if (self) return { kind: 'own', serviceId: self.serviceId };
  const place = settlementOf(records[0]!.houseAddress);
  const here = usable.filter((r) => settlementOf(r.address) === place);
  if (here.length > 0) {
    const services = new Set(here.map((r) => r.serviceId));
    return services.size === 1 ? { kind: 'own', serviceId: here[0]!.serviceId } : UNCLEAR;
  }
  // Своя запись есть, но не используется либо населённый пункт указан только у одной из записей — решает человек.
  const doubtful = mine.some((r) => {
    const other = settlementOf(r.address);
    return other === place || !other || !place;
  });
  return doubtful ? UNCLEAR : { kind: 'foreign', serviceId: null };
}

/** Чей дом. Свои разделы не заданы (core.house_scope) — все дома свои, как раньше. Дом не найден (null) — неясно. */
export async function houseStanding(db: Queryable, houseId: string | null): Promise<HouseStanding> {
  const sections = await ownSections(db);
  if (!sections) return { kind: 'own', serviceId: houseId ? await serviceOfHouse(db, houseId) : null };
  return houseId ? standingOf(await recordsAtAddress(db, houseId), sectionPatterns(sections)) : UNCLEAR;
}

/** Причина «нужен человек» у задачи по такому дому; у своего — нет. */
export const HOUSE_ATTENTION = { own: undefined, foreign: 'foreign_house', unclear: 'house_unclear' } as const;
export type HouseAttention = NonNullable<(typeof HOUSE_ATTENTION)[keyof typeof HOUSE_ATTENTION]>;
