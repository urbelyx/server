import type { Queryable } from '../../../db/pool.ts';

export interface OrgSettings {
  /** Учитывать отметку «закрыто диспетчером» из учётной системы: задача создаётся уже закрытой. */
  honorDispatcherClosed: boolean;
}

export const DEFAULTS: OrgSettings = { honorDispatcherClosed: false };

/** Настройки организации (видна одна организация — правило строк). Нет строки — значения по умолчанию. */
export async function getOrgSettings(db: Queryable): Promise<OrgSettings> {
  const { rows } = await db.query<OrgSettings>(
    `select honor_dispatcher_closed as "honorDispatcherClosed" from core.org_settings`,
  );
  return rows[0] ?? DEFAULTS;
}

export async function saveOrgSettings(db: Queryable, orgId: string, s: OrgSettings): Promise<void> {
  await db.query(
    `insert into core.org_settings (org_id, honor_dispatcher_closed) values ($1, $2)
     on conflict (org_id) do update set honor_dispatcher_closed = excluded.honor_dispatcher_closed, updated_at = now()`,
    [orgId, s.honorDispatcherClosed],
  );
}
