// Работа другой организации по нашей открытой заявке (core.partner_works): действующая у заявки одна, законченные остаются историей.
import type { Queryable } from '../../../db/pool.ts';

/** Что отметил человек; closed — работа кончилась вместе с заявкой. */
export type PartnerOutcome = 'finished' | 'refused' | 'silent';

export interface PartnerWork {
  partnerId: string;
  partnerTitle: string;
  acceptedBy: string;
  acceptedAt: string;
  note: string | null;
  at: string;
  byName: string | null;
}

/** Кто работает по заявке сейчас — полем в списке полей core.tasks. */
export const PARTNER_WORK_JSON = `(select json_build_object('partnerId', k.partner_id, 'partnerTitle', p.title, 'acceptedBy', k.accepted_by,
    'acceptedAt', k.accepted_at, 'note', k.note, 'at', k.created_at, 'byName', (select x.name from core.people x where x.id = k.created_by))
  from core.partner_works k join core.partner_orgs p on p.id = k.partner_id where k.task_id = core.tasks.id and k.ended_at is null)`;

export interface NewPartnerWork {
  orgId: string;
  taskId: string;
  partnerId: string;
  acceptedBy: string;
  acceptedAt: string;
  note: string | null;
  by: string;
}

export async function insertPartnerWork(db: Queryable, w: NewPartnerWork): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.partner_works (org_id, task_id, partner_id, accepted_by, accepted_at, note, created_by)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [w.orgId, w.taskId, w.partnerId, w.acceptedBy, w.acceptedAt, w.note, w.by]);
  return rows[0]!.id;
}

/** Закончить действующую работу; null — по заявке никто не работает. */
export async function endPartnerWork(db: Queryable, taskId: string, outcome: PartnerOutcome | 'closed', by: string | null): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `update core.partner_works set ended_at = now(), outcome = $2, ended_by = $3 where task_id = $1 and ended_at is null returning id`, [taskId, outcome, by]);
  return rows[0]?.id ?? null;
}

/** Названия организаций по номерам работ — для истории заявки. */
export async function partnersOfWorks(db: Queryable, taskId: string): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; title: string }>(
    `select k.id, p.title from core.partner_works k join core.partner_orgs p on p.id = k.partner_id where k.task_id = $1`, [taskId]);
  return new Map(rows.map((r) => [r.id, r.title]));
}
