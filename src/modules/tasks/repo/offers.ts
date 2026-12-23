// Предложения заявок исполнителям (core.task_offers).
import type { Queryable } from '../../../db/pool.ts';

export type OfferStatus = 'offered' | 'accepted' | 'declined' | 'withdrawn';
export type DeclineReason = 'busy' | 'not_mine' | 'no_parts' | 'shift_ends' | 'other';

export async function insertOffers(
  db: Queryable, orgId: string, o: { taskId: string; cycle: number; personIds: string[]; offeredAt: Date; expiresAt: Date },
): Promise<void> {
  await db.query(
    `insert into core.task_offers (org_id, task_id, person_id, cycle, offered_at, expires_at)
     select $1, $2, p, $4, $5, $6 from unnest($3::uuid[]) p`,
    [orgId, o.taskId, o.personIds, o.cycle, o.offeredAt, o.expiresAt],
  );
}

/** Предложения подбора: кому и чем кончилось. */
export async function offersOf(db: Queryable, taskId: string, cycle: number): Promise<{ personId: string; status: OfferStatus }[]> {
  const { rows } = await db.query<{ personId: string; status: OfferStatus }>(
    `select person_id as "personId", status from core.task_offers where task_id = $1 and cycle = $2`, [taskId, cycle]);
  return rows;
}

export async function answerOffer(
  db: Queryable, o: { taskId: string; cycle: number; personId: string; status: 'accepted' | 'declined'; reason?: DeclineReason; comment?: string },
): Promise<void> {
  await db.query(
    `update core.task_offers set status = $4, reason = $5, comment = $6, answered_at = now()
     where task_id = $1 and cycle = $2 and person_id = $3`,
    [o.taskId, o.cycle, o.personId, o.status, o.reason ?? null, o.comment?.trim() || null],
  );
}

/** Отозвать всё, на что ещё не ответили; возвращает, у кого отозвали. */
export async function withdrawOffers(db: Queryable, taskId: string): Promise<string[]> {
  const { rows } = await db.query<{ personId: string }>(
    `update core.task_offers set status = 'withdrawn', answered_at = now()
     where task_id = $1 and status = 'offered' returning person_id as "personId"`, [taskId]);
  return rows.map((r) => r.personId);
}

/** Время ответа вышло у всех сразу: людей позвали, предложения больше не в загрузке. Принять ещё можно. Возвращает, у кого освободилось место. */
export async function expireOffers(db: Queryable, taskId: string, now: Date): Promise<string[]> {
  const { rows } = await db.query<{ personId: string }>(
    `update core.task_offers set expires_at = $2 where task_id = $1 and status = 'offered' and expires_at > $2
     returning person_id as "personId"`, [taskId, now]);
  return rows.map((r) => r.personId);
}

/** Кто из этих людей ещё может принять заявку (для уведомления: за секунды до отправки её могли взять). */
export async function stillOffered(db: Queryable, taskId: string, personIds: string[]): Promise<string[]> {
  const { rows } = await db.query<{ personId: string }>(
    `select person_id as "personId" from core.task_offers where task_id = $1 and status = 'offered' and person_id = any($2::uuid[])`,
    [taskId, personIds]);
  return rows.map((r) => r.personId);
}

export interface MyOffer {
  taskId: string;
  number: number;
  title: string;
  serviceName: string;
  address: string | null;
  dueAt: string;
  complexity: number;
  offeredAt: string;
  expiresAt: string;
  expired: boolean;
}

/**
 * Предложения сотруднику по заявкам, которые никто не взял. Адрес — только из реестра домов: в тексте обращения
 * может стоять квартира, а она открывается после принятия.
 */
export async function myOffers(db: Queryable, personId: string): Promise<MyOffer[]> {
  const { rows } = await db.query<MyOffer>(
    `select t.id as "taskId", t.number::int as number, coalesce(w.title, 'Заявка') as title, s.title as "serviceName",
       h.address->>'text' as address, t.due_at as "dueAt", coalesce(t.complexity, w.complexity, 2)::int as complexity,
       o.offered_at as "offeredAt", o.expires_at as "expiresAt", o.expires_at <= now() as expired
     from core.task_offers o
     join core.tasks t on t.id = o.task_id and t.status = 'new'
     join core.services s on s.id = t.service_id
     left join core.work_types w on w.id = t.work_type_id
     left join core.houses h on h.id = t.house_id
     where o.person_id = $1 and o.status = 'offered'
     order by t.due_at, t.number limit 100`,
    [personId],
  );
  return rows;
}

export interface TaskOffer {
  personId: string;
  personName: string;
  status: OfferStatus;
  offeredAt: string;
  expiresAt: string;
  answeredAt: string | null;
  reason: DeclineReason | null;
  comment: string | null;
}

/** Предложения последнего подбора с именами — для диспетчера и начальника. */
export async function taskOffers(db: Queryable, taskId: string): Promise<TaskOffer[]> {
  const { rows } = await db.query<TaskOffer>(
    `select o.person_id as "personId", p.name as "personName", o.status, o.offered_at as "offeredAt",
       o.expires_at as "expiresAt", o.answered_at as "answeredAt", o.reason, o.comment
     from core.task_offers o join core.people p on p.id = o.person_id
     where o.task_id = $1 and o.cycle = (select cycle from core.task_dispatch where task_id = $1)
     order by o.offered_at, p.name`,
    [taskId],
  );
  return rows;
}
