import type { Queryable } from '../../../db/pool.ts';

export type DeliveryMode = 'on_duty' | 'via_master' | 'manual';

export interface Service {
  id: string;
  orgId: string;
  title: string;
  deliveryMode: DeliveryMode;
  isDefault: boolean;
  createdAt: string;
}

const COLS = `id, org_id as "orgId", title, delivery_mode as "deliveryMode", is_default as "isDefault", created_at as "createdAt"`;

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
}

/** Служба по умолчанию в организации одна: перед назначением новой снимаем отметку со старой. */
async function clearDefault(db: Queryable, f: ServiceFields): Promise<void> {
  if (f.isDefault) await db.query(`update core.services set is_default = false where is_default`);
}

export async function insertService(db: Queryable, orgId: string, f: ServiceFields): Promise<string> {
  await clearDefault(db, f);
  const { rows } = await db.query<{ id: string }>(
    `insert into core.services (org_id, title, delivery_mode, is_default) values ($1, $2, $3, $4) returning id`,
    [orgId, f.title, f.deliveryMode, f.isDefault ?? false],
  );
  return rows[0]!.id;
}

export async function updateService(db: Queryable, id: string, f: ServiceFields): Promise<void> {
  await clearDefault(db, f);
  await db.query(
    `update core.services set title = coalesce($2, title), delivery_mode = coalesce($3, delivery_mode),
       is_default = coalesce($4, is_default) where id = $1`,
    [id, f.title ?? null, f.deliveryMode ?? null, f.isDefault ?? null],
  );
}
