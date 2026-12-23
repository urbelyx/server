// Кому отдано обращение: дали контакты или приняла другая организация (core.partner_referrals).
import type { Queryable } from '../../../db/pool.ts';

export interface NewReferral {
  taskId: string;
  orgId: string;
  kind: 'contacts' | 'passed';
  partnerId: string;
  phone: string | null;
  hours: string | null;
  acceptedBy: string | null;
  acceptedAt: string | null;
  note: string | null;
  /** null — бот. */
  by: string | null;
}

export async function insertReferral(db: Queryable, h: NewReferral): Promise<void> {
  await db.query(
    `insert into core.partner_referrals (task_id, org_id, kind, partner_id, phone, hours, accepted_by, accepted_at, note, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [h.taskId, h.orgId, h.kind, h.partnerId, h.phone, h.hours, h.acceptedBy, h.acceptedAt, h.note, h.by],
  );
}

/** Поле referral задачи — подзапросом в SELECT задач (null у остальных). */
export const REFERRAL_JSON = `(select json_build_object('kind', h.kind, 'partnerId', h.partner_id, 'partnerTitle', p.title,
    'phone', h.phone, 'hours', h.hours, 'acceptedBy', h.accepted_by, 'acceptedAt', h.accepted_at, 'note', h.note,
    'at', h.created_at, 'byName', (select x.name from core.people x where x.id = h.created_by))
  from core.partner_referrals h join core.partner_orgs p on p.id = h.partner_id where h.task_id = core.tasks.id)`;

/** Кому звонок передала внешняя система. Только факт передачи, не признак аварии. */
export const EXTERNAL_ROUTE = `(select c.routed_to from integration.calls c where c.task_id = core.tasks.id limit 1)`;
