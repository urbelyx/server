// Отключения одного адреса — коротко, для показа рядом с заявкой. Связь жалобы с отключением решает не этот показ, а verify.ts.
import type { Queryable } from '../../../db/pool.ts';
import { scopeOf, type Principal } from '../../rights/index.ts';
import { openOutagesAt } from '../repo/list.ts';
import type { OutageFull, Resource } from '../repo/outages.ts';
import { viewScope } from './access.ts';
import { startOf, type Part } from './places.ts';
import { isOverdue, started } from './view.ts';

export interface OutageAtHouse {
  id: string;
  resource: Resource;
  kind: OutageFull['kind'];
  state: 'active' | 'planned' | 'unconfirmed';
  startsAt: Date | null;
  endsAt: Date | null;
  overdue: boolean;
  places: string[];
}

const PART: Record<Exclude<Part, 'house'>, string> = { entrance: 'подъезд', riser: 'стояк' };

function brief(o: OutageFull, houseIds: string[]): OutageAtHouse {
  const here = o.places.filter((p) => houseIds.includes(p.houseId) && !p.restoredAt);
  const known = here.filter((p) => p.confirmedAt);
  const sure = o.state === 'confirmed' && known.length > 0;
  const shown = sure ? known : here;
  return {
    id: o.id, resource: o.resource, kind: o.kind, state: !sure ? 'unconfirmed' : started(o) ? 'active' : 'planned',
    startsAt: startOf(o), endsAt: o.plannedEndAt, overdue: isOverdue(o),
    places: shown.some((p) => p.part === 'house') ? [] : shown.map((p) => `${PART[p.part as keyof typeof PART]} ${p.name}`),
  };
}

/** null — права видеть отключения нет: «нет отключений» такому человеку говорить нельзя. */
export async function outagesAtHouse(db: Queryable, me: Principal, houseIds: string[]): Promise<OutageAtHouse[] | null> {
  if (scopeOf(me, 'outages.view') === null) return null;
  const order = ['active', 'unconfirmed', 'planned'];
  return (await openOutagesAt(db, viewScope(me), houseIds)).map((o) => brief(o, houseIds)).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
}
