// Склейка домов в базе: кандидаты, перенос связей, запись для отката (core.house_merges).
import type { Queryable } from '../../../db/pool.ts';
import type { MergeCandidate } from '../service/merge-plan.ts';

/** Все несклеенные дома организации с числами для выбора главного дома.
 *  merged_into читается через to_jsonb: пробный прогон работает и до миграции 0034. */
export async function mergeCandidates(db: Queryable): Promise<MergeCandidate[]> {
  const { rows } = await db.query<MergeCandidate & { createdAt: Date }>(
    `select h.id, h.address, h.active, h.service_id as "serviceId", h.created_at as "createdAt",
       (select count(*) from core.house_links l join integration.accounts a
          on a.org_id = l.org_id and a.connector = l.connector and a.house_external_id = l.external_id and a.active
        where l.house_id = h.id)::int as "openAccounts",
       (select count(*) from core.tasks t where t.house_id = h.id)::int as tasks,
       array(select distinct u.name from core.house_links l
          join integration.houses ih on ih.org_id = l.org_id and ih.connector = l.connector and ih.external_id = l.external_id
          join integration.units u on u.org_id = ih.org_id and u.connector = ih.connector and u.external_id = ih.unit_external_id
        where l.house_id = h.id order by u.name) as units
     from core.houses h where to_jsonb(h)->>'merged_into' is null order by h.created_at, h.id`,
  );
  return rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() }));
}

export interface MovedLink {
  connector: string;
  externalId: string;
  wasPrimary: boolean;
}

/** Связи дома переходят к главному дому (не главными). */
export async function moveLinks(db: Queryable, fromId: string, intoId: string): Promise<MovedLink[]> {
  const { rows } = await db.query<MovedLink>(
    `with old as (select connector, external_id, is_primary from core.house_links where house_id = $1 for update)
     update core.house_links l set house_id = $2, is_primary = false
     from old where l.connector = old.connector and l.external_id = old.external_id and l.house_id = $1
     returning l.connector, l.external_id as "externalId", old.is_primary as "wasPrimary"`,
    [fromId, intoId],
  );
  return rows;
}

/** Вернуть связи склеенному дому. */
export async function restoreLinks(db: Queryable, fromId: string, intoId: string, links: MovedLink[]): Promise<void> {
  for (const l of links) {
    await db.query(
      `update core.house_links set house_id = $1, is_primary = $4 where connector = $2 and external_id = $3 and house_id = $5`,
      [fromId, l.connector, l.externalId, l.wasPrimary, intoId],
    );
  }
}

export async function houseState(db: Queryable, id: string): Promise<{ active: boolean; serviceId: string | null } | null> {
  const { rows } = await db.query<{ active: boolean; serviceId: string | null }>(
    `select active, service_id as "serviceId" from core.houses where id = $1 for update`,
    [id],
  );
  return rows[0] ?? null;
}

export async function setHouse(
  db: Queryable,
  id: string,
  v: { active: boolean; serviceId: string | null; mergedInto: string | null },
): Promise<void> {
  await db.query(
    `update core.houses set active = $2, service_id = $3, merged_into = $4, updated_at = now() where id = $1`,
    [id, v.active, v.serviceId, v.mergedInto],
  );
}

export interface MergeRecord {
  id: string;
  batchId: string;
  intoHouse: string;
  fromHouse: string;
  links: MovedLink[];
  taskIds: string[];
  noticeIds: string[];
  fromActive: boolean;
  fromServiceId: string | null;
  intoServiceBefore: string | null;
  intoActiveBefore: boolean;
}

export async function saveMerge(db: Queryable, orgId: string, m: Omit<MergeRecord, 'id'>, reason: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.house_merges (org_id, batch_id, into_house, from_house, links, task_ids, notice_ids, from_active,
       from_service_id, into_service_before, into_active_before, reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
    [orgId, m.batchId, m.intoHouse, m.fromHouse, JSON.stringify(m.links), m.taskIds, m.noticeIds, m.fromActive,
      m.fromServiceId, m.intoServiceBefore, m.intoActiveBefore, reason],
  );
  return rows[0]!.id;
}

/** Склейки пакета, ещё не откатанные, — последние первыми. */
export async function batchMerges(db: Queryable, batchId: string): Promise<MergeRecord[]> {
  const { rows } = await db.query<MergeRecord>(
    `select id, batch_id as "batchId", into_house as "intoHouse", from_house as "fromHouse", links, task_ids as "taskIds",
       notice_ids as "noticeIds", from_active as "fromActive", from_service_id as "fromServiceId",
       into_service_before as "intoServiceBefore", into_active_before as "intoActiveBefore"
     from core.house_merges where batch_id = $1 and undone_at is null order by created_at desc, id desc for update`,
    [batchId],
  );
  return rows;
}

export async function markUndone(db: Queryable, id: string): Promise<void> {
  await db.query(`update core.house_merges set undone_at = now() where id = $1`, [id]);
}

/** Главный дом: склеенный дом ведёт к дому, в который его склеили (цепочка не длиннее пяти шагов). */
export async function canonicalHouseId(db: Queryable, id: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `with recursive c(id, next, depth) as (
       select id, merged_into, 0 from core.houses where id = $1
       union all select h.id, h.merged_into, c.depth + 1 from core.houses h join c on h.id = c.next where c.depth < 5
     ) select id from c order by depth desc limit 1`,
    [id],
  );
  return rows[0]?.id ?? id;
}
