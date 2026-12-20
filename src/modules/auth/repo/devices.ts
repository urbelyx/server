import type { Queryable } from '../../../db/pool.ts';

export interface DeviceRow {
  id: string;
  personId: string;
  name: string;
  createdAt: string;
  approvedAt: string | null;
  lastSeenAt: string | null;
  secret: string | null;
  secretDeliveredAt: string | null;
  lastStep: number | null;
}

const cols = (t = '') => `${t}id, ${t}person_id as "personId", ${t}name, ${t}created_at as "createdAt",
  ${t}approved_at as "approvedAt", ${t}last_seen_at as "lastSeenAt", ${t}totp_secret as secret,
  ${t}secret_delivered_at as "secretDeliveredAt", ${t}totp_last_step::float8 as "lastStep"`;
const COLS = cols();

/** Найти или завести телефон человека по номеру установки (живой, не отвязанный). */
export async function upsertDevice(
  db: Queryable, d: { orgId: string; personId: string; keyHash: Buffer; name: string; approvedBy?: string },
): Promise<DeviceRow & { created: boolean }> {
  const found = await db.query<DeviceRow>(
    `update auth.devices set name = case when $3 <> '' then $3 else name end, last_seen_at = now(),
       approved_at = coalesce(approved_at, case when $4::uuid is not null then now() end),
       approved_by = coalesce(approved_by, $4::uuid)
     where person_id = $1 and key_hash = $2 and revoked_at is null returning ${COLS}`,
    [d.personId, d.keyHash, d.name, d.approvedBy ?? null],
  );
  if (found.rows[0]) return { ...found.rows[0], created: false };
  const { rows } = await db.query<DeviceRow>(
    `insert into auth.devices (org_id, person_id, key_hash, name, approved_at, approved_by, last_seen_at)
     values ($1, $2, $3, $4, case when $5::uuid is not null then now() end, $5::uuid, now()) returning ${COLS}`,
    [d.orgId, d.personId, d.keyHash, d.name, d.approvedBy ?? null],
  );
  return { ...rows[0]!, created: true };
}

export async function deviceById(db: Queryable, id: string): Promise<DeviceRow | null> {
  const { rows } = await db.query<DeviceRow>(`select ${COLS} from auth.devices where id = $1 and revoked_at is null`, [id]);
  return rows[0] ?? null;
}

export async function devicesOfPerson(db: Queryable, personId: string): Promise<DeviceRow[]> {
  const { rows } = await db.query<DeviceRow>(
    `select ${COLS} from auth.devices where person_id = $1 and revoked_at is null order by created_at desc`, [personId]);
  return rows;
}

export async function approvedDevices(db: Queryable, personId: string): Promise<DeviceRow[]> {
  return (await devicesOfPerson(db, personId)).filter((d) => d.approvedAt !== null);
}

export async function listDevices(db: Queryable, state: 'pending' | 'approved' | 'all'): Promise<(DeviceRow & { personName: string })[]> {
  const { rows } = await db.query<DeviceRow & { personName: string }>(
    `select ${cols('d.')}, p.name as "personName"
     from auth.devices d join core.people p on p.id = d.person_id
     where d.revoked_at is null and p.active
       and ($1 = 'all' or ($1 = 'pending') = (d.approved_at is null))
     order by d.created_at desc`,
    [state],
  );
  return rows;
}

export async function approve(db: Queryable, id: string, by: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update auth.devices set approved_at = now(), approved_by = $2, totp_secret = null, secret_delivered_at = null
     where id = $1 and revoked_at is null and approved_at is null`, [id, by]);
  return (rowCount ?? 0) > 0;
}

/** Снова ждать подтверждения (потерян секрет). */
export async function unapprove(db: Queryable, id: string): Promise<void> {
  await db.query(
    `update auth.devices set approved_at = null, approved_by = null, totp_secret = null, secret_delivered_at = null, totp_last_step = null
     where id = $1`, [id]);
}

export async function deliverSecret(db: Queryable, id: string, sealed: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update auth.devices set totp_secret = $2, secret_delivered_at = now() where id = $1 and secret_delivered_at is null`, [id, sealed]);
  return (rowCount ?? 0) > 0;
}

export async function markStep(db: Queryable, id: string, step: number): Promise<void> {
  await db.query(`update auth.devices set totp_last_step = $2 where id = $1`, [id, step]);
}

/** Отвязать телефон: входы с него закрываются. */
export async function revoke(db: Queryable, personId: string, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update auth.devices set revoked_at = now() where id = $1 and person_id = $2 and revoked_at is null`, [id, personId]);
  if (!rowCount) return false;
  await db.query(`update auth.sessions set revoked_at = now() where device_id = $1 and revoked_at is null`, [id]);
  return true;
}

export async function setSessionDevice(db: Queryable, tokenHash: Buffer, deviceId: string | null, verified: boolean): Promise<void> {
  await db.query(`update auth.sessions set device_id = $2, verified = $3 where token_hash = $1`, [tokenHash, deviceId, verified]);
}

export interface SessionDevice {
  verified: boolean;
  client: string;
  deviceId: string | null;
  approved: boolean;
}

export async function sessionDevice(db: Queryable, sessionId: string): Promise<SessionDevice | null> {
  const { rows } = await db.query<SessionDevice>(
    `select s.verified, s.client, s.device_id as "deviceId", (d.approved_at is not null and d.revoked_at is null) as approved
     from auth.sessions s left join auth.devices d on d.id = s.device_id where s.id = $1`, [sessionId]);
  return rows[0] ?? null;
}
