import type { Queryable } from '../../../db/pool.ts';
import type { HouseRef, Resident } from '../service/types.ts';

export interface ResidentRow extends Resident {
  id: string;
}

/** Житель по номеру в мессенджере; новый создаётся. Имя обновляется, если мессенджер прислал другое. */
export async function upsertResident(db: Queryable, orgId: string, channel: string, externalId: string, name: string | null): Promise<ResidentRow> {
  const { rows } = await db.query<ResidentRow>(
    `insert into channel.residents (org_id, channel, external_id, name) values ($1, $2, $3, $4)
     on conflict (org_id, channel, external_id) do update
       set name = coalesce(excluded.name, channel.residents.name), updated_at = now()
     returning id, phone, last_address as "lastAddress"`,
    [orgId, channel, externalId, name],
  );
  return rows[0]!;
}

export async function getResident(db: Queryable, id: string): Promise<ResidentRow> {
  const { rows } = await db.query<ResidentRow>(
    `select id, phone, phone_verified as "phoneVerified", last_address as "lastAddress" from channel.residents where id = $1`,
    [id],
  );
  return rows[0]!;
}

/** Номер жителя в мессенджере. */
export async function externalIdOf(db: Queryable, id: string): Promise<string> {
  const { rows } = await db.query<{ externalId: string }>(`select external_id as "externalId" from channel.residents where id = $1`, [id]);
  return rows[0]!.externalId;
}

/** Номер жителя, только если он пришёл кнопкой мессенджера. */
export async function verifiedPhone(db: Queryable, id: string): Promise<string | null> {
  const { rows } = await db.query<{ phone: string }>(`select phone from channel.residents where id = $1 and phone_verified`, [id]);
  return rows[0]?.phone ?? null;
}

export async function updateResident(db: Queryable, id: string, r: { phone?: string | null; verified?: boolean; lastAddress?: HouseRef | null }) {
  await db.query(
    `update channel.residents set phone = coalesce($2, phone), phone_verified = case when $2::text is null then phone_verified when $3::boolean is not null then $3
       when $2 = phone then phone_verified else false end,
       last_address = case when $4::boolean then $5::jsonb else last_address end, updated_at = now() where id = $1`,
    [id, r.phone ?? null, r.verified ?? null, r.lastAddress !== undefined, r.lastAddress ?? null],
  );
}
