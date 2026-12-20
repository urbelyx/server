import type { Queryable } from '../../../db/pool.ts';

export type DeliveryMode = 'on_duty' | 'via_master' | 'manual';

export interface Escalation {
  notTakenMinutes: number | null;
  directorAfterMinutes: number | null;
}

export interface Service {
  id: string;
  orgId: string;
  title: string;
  deliveryMode: DeliveryMode;
  isDefault: boolean;
  escalation: Escalation;
  phone: string | null;
  createdAt: string;
}

const COLS = `id, org_id as "orgId", title, delivery_mode as "deliveryMode", is_default as "isDefault",
  json_build_object('notTakenMinutes', not_taken_minutes, 'directorAfterMinutes', director_after_minutes) as escalation,
  phone, created_at as "createdAt"`;

export async function listServices(db: Queryable, ids: string[] | null): Promise<Service[]> {
  const { rows } = await db.query<Service>(
    `select ${COLS} from core.services where ($1::uuid[] is null or id = any($1)) order by title, id`,
    [ids],
  );
  return rows;
}

export async function getService(db: Queryable, id: string): Promise<Service | null> {
  const { rows } = await db.query<Service>(`select ${COLS} from core.services where id = $1`, [id]);
  return rows[0] ?? null;
}

export async function getDefaultService(db: Queryable): Promise<Service | null> {
  const { rows } = await db.query<Service>(`select ${COLS} from core.services where is_default`);
  return rows[0] ?? null;
}

export interface ServiceFields {
  title?: string;
  deliveryMode?: DeliveryMode;
  isDefault?: boolean;
  escalation?: Escalation;
  /** Телефон службы; пустая строка — убрать. */
  phone?: string | null;
}

/** Служба по умолчанию в организации одна: перед назначением новой снимаем отметку со старой. */
async function clearDefault(db: Queryable, f: ServiceFields): Promise<void> {
  if (f.isDefault) await db.query(`update core.services set is_default = false where is_default`);
}

/** null в настройке — шаг выключен; при создании незаданные значения берутся по умолчанию (30 минут, сутки). */
function escalationValues(f: ServiceFields): [number | null, number | null] {
  return [f.escalation?.notTakenMinutes ?? null, f.escalation?.directorAfterMinutes ?? null];
}

export async function insertService(db: Queryable, orgId: string, f: ServiceFields): Promise<string> {
  await clearDefault(db, f);
  const { rows } = await db.query<{ id: string }>(
    `insert into core.services (org_id, title, delivery_mode, is_default, not_taken_minutes, director_after_minutes, phone)
     values ($1, $2, $3, $4, coalesce($5, 30), coalesce($6, 1440), $7) returning id`,
    [orgId, f.title, f.deliveryMode, f.isDefault ?? false, ...escalationValues(f), f.phone?.trim() || null],
  );
  return rows[0]!.id;
}

export async function updateService(db: Queryable, id: string, f: ServiceFields): Promise<void> {
  await clearDefault(db, f);
  await db.query(
    `update core.services set title = coalesce($2, title), delivery_mode = coalesce($3, delivery_mode),
       is_default = coalesce($4, is_default),
       not_taken_minutes = case when $5 then $6 else not_taken_minutes end,
       director_after_minutes = case when $5 then $7 else director_after_minutes end,
       phone = case when $8 then $9 else phone end
     where id = $1`,
    [id, f.title ?? null, f.deliveryMode ?? null, f.isDefault ?? null, f.escalation !== undefined, ...escalationValues(f),
      f.phone !== undefined, f.phone?.trim() || null],
  );
}

/** Названия служб по номерам (для подписей в истории). */
export async function titlesOf(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await db.query<{ id: string; title: string }>(`select id, title from core.services where id = any($1::uuid[])`, [ids]);
  return new Map(rows.map((r) => [r.id, r.title]));
}
