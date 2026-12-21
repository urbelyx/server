// Напоминания о поверке: приборы подтверждённых счетов, у которых срок поверки в ближайшие дни, без прошлого напоминания.
import type { Queryable } from '../../../db/pool.ts';

export interface DueMeter {
  residentId: string;
  channel: string;
  chatId: string;
  connector: string;
  meterExternalId: string;
  service: string;
  dueOn: string;
  number: string;
}

export async function dueMeters(db: Queryable, days: number, limit = 500): Promise<DueMeter[]> {
  const { rows } = await db.query<DueMeter>(
    `select distinct on (l.resident_id, m.external_id) l.resident_id as "residentId", l.channel, l.chat_id as "chatId",
       m.connector, m.external_id as "meterExternalId", m.service, to_char(m.next_verification_on, 'YYYY-MM-DD') as "dueOn",
       a.number
     from channel.account_links l
     join integration.meters m on m.connector = l.connector and m.account_external_id = l.account_external_id and m.active
     join integration.accounts a on a.connector = l.connector and a.external_id = l.account_external_id
     where l.status = 'confirmed' and m.next_verification_on between current_date and current_date + $1::int
       and not exists (select 1 from channel.meter_reminders r where r.resident_id = l.resident_id and r.connector = m.connector
         and r.meter_external_id = m.external_id and r.due_on = m.next_verification_on)
     order by l.resident_id, m.external_id, l.created_at
     limit $2`,
    [days, limit],
  );
  return rows;
}

/** Отметить напоминание; false — его уже отметил другой запуск (тогда не отправляем). */
export async function markReminded(db: Queryable, orgId: string, m: DueMeter): Promise<boolean> {
  const { rowCount } = await db.query(
    `insert into channel.meter_reminders (org_id, resident_id, connector, meter_external_id, due_on) values ($1, $2, $3, $4, $5)
     on conflict do nothing`,
    [orgId, m.residentId, m.connector, m.meterExternalId, m.dueOn],
  );
  return (rowCount ?? 0) > 0;
}
