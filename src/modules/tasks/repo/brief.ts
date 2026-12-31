// Краткий вид заявки для исполнителя до принятия: предложенные ему и те, что он может взять сам.
// Только справочники, реестр домов и то, что диспетчер написал именно для этого вида (offer_note). Квартиры, телефона, имени, фото и любого введённого текста (заголовок,
// описание, адрес из обращения) здесь нет — решение владельца 23.12, при любом порядке доставки в службе.
import type { Queryable } from '../../../db/pool.ts';
import { EMERGENCY_NOW } from '../../dangers/index.ts';

export interface Brief {
  taskId: string;
  number: number;
  title: string;
  detail: string | null;
  /** Слова диспетчера для тех, кто ещё не принял. */
  note: string | null;
  urgency: 'emergency' | 'raised' | 'normal';
  serviceName: string;
  address: string | null;
  dueAt: string;
  complexity: number;
}

/** Нужно для проверок ядра, наружу не отдаётся. */
export interface Hidden { serviceId: string; workTypeId: string | null; specialties: string[] }

/**
 * Заголовок задачи отдавать нельзя: там бывает тема, введённая оператором. Уточнение берём, только если заголовок —
 * это «вид работ: метка» и метка дословно есть в словаре уточнений.
 */
export const BRIEF_DETAIL = `(select h.label from integration.topic_hints h where t.title = w.title || ': ' || h.label limit 1)`;

const BRIEF = `t.id as "taskId", t.number::int as number, coalesce(w.title, 'Вид работ уточняется') as title,
  ${BRIEF_DETAIL} as detail, t.offer_note as note,
  case when ${EMERGENCY_NOW()} then 'emergency'
       when t.escalation_level > 0 then 'raised' else 'normal' end as urgency,
  s.title as "serviceName", h.address->>'text' as address, t.due_at as "dueAt", coalesce(t.complexity, w.complexity, 2)::int as complexity,
  t.service_id as "serviceId", t.work_type_id as "workTypeId", coalesce(w.specialties, '{}') as specialties`;
const JOINS = `join core.services s on s.id = t.service_id
  left join core.work_types w on w.id = t.work_type_id
  left join core.houses h on h.id = t.house_id`;

export interface MyOffer extends Brief { id: string; offeredAt: string; expiresAt: string; expired: boolean }

/** Предложения сотруднику по заявкам, которые никто не взял. */
export async function myOffers(db: Queryable, personId: string): Promise<(MyOffer & Hidden)[]> {
  const { rows } = await db.query<MyOffer & Hidden>(
    `select o.id, ${BRIEF}, o.offered_at as "offeredAt", o.expires_at as "expiresAt", o.expires_at <= now() as expired
     from core.task_offers o
     join core.tasks t on t.id = o.task_id and t.status = 'new' and not ${EMERGENCY_NOW()} ${JOINS}
     where o.person_id = $1 and o.status = 'offered'
     order by t.due_at, t.number limit 100`,
    [personId],
  );
  return rows;
}

export interface OpenTask extends Brief { version: number }
export interface OpenTaskRow extends OpenTask, Hidden {
  dispatch: { state: string; reason: string | null } | null;
  startedAt: Date | null;
  emergency: boolean;
  declined: boolean;
}

/** Новые заявки этих служб без исполнителя, кроме предложенных самому сотруднику и ждущих проверки связи с отключением. */
export async function queueOf(db: Queryable, personId: string, serviceIds: string[]): Promise<OpenTaskRow[]> {
  const mine = (status: string) => `exists (select 1 from core.task_offers o
    where o.task_id = t.id and o.cycle = d.cycle and o.person_id = $1 and o.status = '${status}')`;
  const { rows } = await db.query<OpenTaskRow>(
    `select ${BRIEF}, t.version, ${EMERGENCY_NOW()} as emergency, d.started_at as "startedAt",
       case when d.task_id is not null then json_build_object('state', d.state, 'reason', d.reason) end as dispatch,
       ${mine('declined')} as declined
     from core.tasks t left join core.task_dispatch d on d.task_id = t.id and d.state <> 'closed' ${JOINS}
     where t.service_id = any($2::uuid[]) and t.status = 'new' and t.assignee_id is null and not t.quiet and t.outage_link is distinct from 'check'
       and not ${mine('offered')}
     order by emergency desc, t.due_at, t.number`,
    [personId, serviceIds],
  );
  return rows;
}

/** Краткий вид одной заявки в любом состоянии: для того, кто её больше не видит целиком. */
export async function briefOf(db: Queryable, taskId: string): Promise<Brief | null> {
  const { rows } = await db.query<Brief>(`select ${BRIEF} from core.tasks t ${JOINS} where t.id = $1`, [taskId]);
  return rows[0] ?? null;
}

/** Название работы без введённого текста — для тех, кому пришёл сигнал о заявке, которую они не видят. */
export async function briefTitles(db: Queryable, taskIds: string[]): Promise<Map<string, string>> {
  if (!taskIds.length) return new Map();
  const { rows } = await db.query<Brief>(`select ${BRIEF} from core.tasks t ${JOINS} where t.id = any($1::uuid[])`, [taskIds]);
  return new Map(rows.map((b) => [b.taskId, b.detail ? `${b.title}: ${b.detail}` : b.title]));
}
