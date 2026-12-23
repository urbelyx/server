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

export interface OfferRow { id: string; personId: string; cycle: number; status: OfferStatus }

/** Предложения подбора: кому и чем кончилось. */
export async function offersOf(db: Queryable, taskId: string, cycle: number): Promise<OfferRow[]> {
  const { rows } = await db.query<OfferRow>(
    `select id, person_id as "personId", cycle, status from core.task_offers where task_id = $1 and cycle = $2`, [taskId, cycle]);
  return rows;
}

/** Предложение этому человеку по этой заявке; чужое или по другой заявке — null. */
export async function offerOf(db: Queryable, o: { id: string; taskId: string; personId: string }): Promise<OfferRow | null> {
  const { rows } = await db.query<OfferRow>(
    `select id, person_id as "personId", cycle, status from core.task_offers where id = $1 and task_id = $2 and person_id = $3`,
    [o.id, o.taskId, o.personId]);
  return rows[0] ?? null;
}

export async function answerOffer(
  db: Queryable, o: { id: string; status: 'accepted' | 'declined'; reason?: DeclineReason; comment?: string },
): Promise<void> {
  await db.query(
    `update core.task_offers set status = $2, reason = $3, comment = $4, answered_at = now() where id = $1 and status = 'offered'`,
    [o.id, o.status, o.reason ?? null, o.comment?.trim() || null],
  );
}

/** Отозвать всё, на что ещё не ответили (или только у этих людей); возвращает, у кого отозвали. */
export async function withdrawOffers(db: Queryable, taskId: string, only: string[] | null = null): Promise<string[]> {
  const { rows } = await db.query<{ personId: string }>(
    `with mine as (select id from core.task_offers
       where task_id = $1 and status = 'offered' and ($2::uuid[] is null or person_id = any($2)) order by id for update)
     update core.task_offers o set status = 'withdrawn', answered_at = now() from mine where o.id = mine.id
     returning o.person_id as "personId"`, [taskId, only]);
  return rows.map((r) => r.personId);
}

/** Отозвать всё, на что этот человек ещё не ответил; возвращает заявки. */
export async function withdrawAllOf(db: Queryable, personId: string): Promise<string[]> {
  const { rows } = await db.query<{ taskId: string }>(
    `with mine as (select id from core.task_offers where person_id = $1 and status = 'offered' order by id for update)
     update core.task_offers o set status = 'withdrawn', answered_at = now() from mine where o.id = mine.id
     returning o.task_id as "taskId"`, [personId]);
  return rows.map((r) => r.taskId);
}

/**
 * Заявки, у которых недавно отозвали предложение, а следующему ещё не предложили: отзыв при отключении сотрудника
 * заявку не трогает, продолжает подбор фоновая проверка. Дальше десяти минут подбор ведёт обычный таймер.
 */
export async function withoutReplacement(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ taskId: string }>(
    `select distinct o.task_id as "taskId" from core.task_offers o
     join core.task_dispatch d on d.task_id = o.task_id and d.cycle = o.cycle and d.state in ('offering', 'alerted')
     where o.status = 'withdrawn' and o.answered_at > now() - interval '10 minutes'
       and not exists (select 1 from core.task_offers n where n.task_id = o.task_id and n.cycle = o.cycle and n.offered_at >= o.answered_at)`);
  return rows.map((r) => r.taskId);
}

/** Отозвать все предложения организации или одной службы: заявка → у кого отозвали. Строки — в том же порядке, что и у одной заявки. */
export async function withdrawAll(db: Queryable, serviceId: string | null): Promise<Map<string, string[]>> {
  const { rows } = await db.query<{ taskId: string; personId: string }>(
    `with open as (select o.id from core.task_offers o join core.tasks t on t.id = o.task_id
       where o.status = 'offered' and ($1::uuid is null or t.service_id = $1) order by o.id for update of o)
     update core.task_offers o set status = 'withdrawn', answered_at = now() from open where o.id = open.id
     returning o.task_id as "taskId", o.person_id as "personId"`, [serviceId]);
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.taskId, [...(out.get(r.taskId) ?? []), r.personId]);
  return out;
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

export interface OpenOffer { taskId: string; serviceId: string; workTypeId: string | null; personId: string }

/** Все предложения организации, на которые ещё можно ответить. */
export async function openOffers(db: Queryable): Promise<OpenOffer[]> {
  const { rows } = await db.query<OpenOffer>(
    `select o.task_id as "taskId", t.service_id as "serviceId", t.work_type_id as "workTypeId", o.person_id as "personId"
     from core.task_offers o join core.tasks t on t.id = o.task_id and t.status = 'new' where o.status = 'offered'`);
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
