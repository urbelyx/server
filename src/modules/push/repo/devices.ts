import type { Queryable } from '../../../db/pool.ts';

export interface Device {
  id: string;
  personId: string;
  sessionId: string;
  provider: 'fcm';
  token: string;
}

/** Устройство привязывается к текущему входу; тот же ключ с другого входа переезжает. */
export async function upsertDevice(db: Queryable, d: Omit<Device, 'id'> & { orgId: string }): Promise<void> {
  await db.query(
    `insert into core.push_devices (org_id, person_id, session_id, provider, token) values ($1, $2, $3, $4, $5)
     on conflict (org_id, provider, token) do update set person_id = excluded.person_id, session_id = excluded.session_id,
       updated_at = now()`,
    [d.orgId, d.personId, d.sessionId, d.provider, d.token],
  );
}

export async function removeForSession(db: Queryable, sessionId: string): Promise<void> {
  await db.query(`delete from core.push_devices where session_id = $1`, [sessionId]);
}

export async function devicesOf(db: Queryable, personIds: string[]): Promise<Device[]> {
  if (personIds.length === 0) return [];
  const { rows } = await db.query<Device>(
    `select id, person_id as "personId", session_id as "sessionId", provider, token
     from core.push_devices where person_id = any($1::uuid[])`,
    [personIds],
  );
  return rows;
}

export async function removeDevices(db: Queryable, ids: string[]): Promise<void> {
  if (ids.length) await db.query(`delete from core.push_devices where id = any($1::uuid[])`, [ids]);
}
