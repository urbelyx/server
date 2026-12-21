// Привязки жителей к лицевым счетам. Одна действующая (ждёт или подтверждена) на жителя и счёт.
import type { Queryable } from '../../../db/pool.ts';

export type LinkStatus = 'pending' | 'confirmed' | 'rejected' | 'revoked';
export type LinkReason = 'no_phone' | 'phone_mismatch' | 'payer_changed' | 'phone_removed' | 'by_resident' | 'by_staff';

export interface NewLink {
  orgId: string;
  residentId: string;
  channel: string;
  chatId: string;
  connector: string;
  accountExternalId: string;
  status: 'pending' | 'confirmed';
  method: 'phone' | null;
  reason: LinkReason | null;
  phoneKey: string;
  payerKey: string | null;
}

/** Новая привязка; такая уже действует — вернуть её состояние (повторная проверка не плодит записи). */
export async function addLink(db: Queryable, l: NewLink): Promise<{ id: string; status: LinkStatus }> {
  const { rows } = await db.query<{ id: string; status: LinkStatus }>(
    `insert into channel.account_links (org_id, resident_id, channel, chat_id, connector, account_external_id, status, method,
       reason, phone_key, payer_key, decided_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, case when $7 = 'confirmed' then now() end)
     on conflict (org_id, resident_id, connector, account_external_id) where status in ('pending', 'confirmed') do nothing
     returning id, status`,
    [l.orgId, l.residentId, l.channel, l.chatId, l.connector, l.accountExternalId, l.status, l.method, l.reason, l.phoneKey, l.payerKey],
  );
  if (rows[0]) return rows[0];
  const { rows: old } = await db.query<{ id: string; status: LinkStatus }>(
    `select id, status from channel.account_links where resident_id = $1 and connector = $2 and account_external_id = $3
       and status in ('pending', 'confirmed')`,
    [l.residentId, l.connector, l.accountExternalId],
  );
  return old[0]!;
}

export interface ResidentLink {
  id: string;
  status: 'pending' | 'confirmed';
  method: 'phone' | 'staff' | null;
  connector: string;
  accountExternalId: string;
  phoneKey: string;
  payerKey: string | null;
}

export async function residentLinks(db: Queryable, residentId: string): Promise<ResidentLink[]> {
  const { rows } = await db.query<ResidentLink>(
    `select id, status, method, connector, account_external_id as "accountExternalId", phone_key as "phoneKey", payer_key as "payerKey"
     from channel.account_links where resident_id = $1 and status in ('pending', 'confirmed') order by created_at`,
    [residentId],
  );
  return rows;
}

/**
 * Перевести привязку из одного состояния в другое. Сравнение с ожидаемым состоянием — защита от гонки
 * (сотрудник подтверждает, а житель в это время отвязывает): кто второй, тот ничего не меняет.
 */
export async function decide(
  db: Queryable,
  id: string,
  from: LinkStatus[],
  to: { status: LinkStatus; method?: 'staff'; reason?: LinkReason | null; by?: string | null },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `update channel.account_links set status = $3, method = coalesce($4, method), reason = coalesce($5, reason),
       decided_at = now(), decided_by = $6, version = version + 1
     where id = $1 and status = any ($2::text[])`,
    [id, from, to.status, to.method ?? null, to.reason ?? null, to.by ?? null],
  );
  return (rowCount ?? 0) > 0;
}

/** Действующие привязки, у которых в учётной системе пропал телефон проверки или сменился плательщик. */
export async function staleLinks(db: Queryable, residentId: string | null = null, limit = 500): Promise<{ id: string; reason: LinkReason }[]> {
  const { rows } = await db.query<{ id: string; reason: LinkReason }>(
    `select l.id, case when l.payer_key is not null and (c.active is not true or l.payer_key <> md5(coalesce(c.payer_name, '')))
       then 'payer_changed' else 'phone_removed' end as reason
     from channel.account_links l
     left join integration.contacts c on c.connector = l.connector and c.account_external_id = l.account_external_id
     where l.status = 'confirmed' and (
       (l.payer_key is not null and (c.active is not true or l.payer_key <> md5(coalesce(c.payer_name, ''))))
       or (l.method = 'phone' and not (l.phone_key = any (coalesce(c.phone_keys, '{}')))))
       and ($2::uuid is null or l.resident_id = $2)
     limit $1`,
    [limit, residentId],
  );
  return rows;
}
