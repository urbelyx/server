// Оповещения жителям по дому. Пока только черновики: жителям ничего не публикуется.
import type { Queryable } from '../../../db/pool.ts';

export interface HouseNotice {
  id: string;
  houseId: string | null;
  addressText: string;
  title: string;
  text: string | null;
  status: 'draft';
  source: { kind: 'manual' | 'call' | 'messenger'; externalId: string | null };
  receivedAt: string;
  untilAt: string | null;
  externalState: string | null;
  /** Отключение, зарегистрированное по этому черновику. */
  outageId: string | null;
  createdAt: string;
}

const SELECT = `select id, house_id as "houseId", address_text as "addressText", title, text, status,
  json_build_object('kind', source_kind, 'externalId', source_external_id) as source,
  received_at as "receivedAt", until_at as "untilAt", external_state as "externalState", created_at as "createdAt",
  (select o.id from core.outages o where o.notice_id = core.house_notices.id and o.state <> 'cancelled') as "outageId"
  from core.house_notices`;

export async function listNotices(db: Queryable, limit = 200): Promise<HouseNotice[]> {
  const { rows } = await db.query<HouseNotice>(`${SELECT} order by created_at desc, id desc limit $1`, [limit]);
  return rows;
}

export async function noticeExists(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.house_notices where id = $1`, [id]);
  return (rowCount ?? 0) > 0;
}

export interface NoticeFromSource {
  orgId: string;
  houseId: string | null;
  addressText: string;
  title: string;
  text: string | null;
  sourceKind: 'call' | 'messenger';
  sourceId: string;
  receivedAt: string;
  untilAt: string | null;
  externalState: string | null;
}

/** Черновик по обращению; повторная присылка того же обращения обновляет его. */
export async function upsertNotice(db: Queryable, n: NoticeFromSource): Promise<{ id: string; created: boolean; changed: boolean }> {
  const fields = 'row(house_id, address_text, title, text, until_at, external_state)::text';
  const { rows } = await db.query<{ id: string; created: boolean; changed: boolean }>(
    `with old as (select ${fields} as d from core.house_notices where source_kind = $7 and source_external_id = $8)
     insert into core.house_notices as h (org_id, house_id, address_text, title, text, source_kind, source_external_id,
       received_at, until_at, external_state)
     values ($1, $2, $3, $4, $5, $7, $8, $6, $9, $10)
     on conflict (org_id, source_kind, source_external_id) where source_external_id is not null do update set
       house_id = excluded.house_id, address_text = excluded.address_text, title = excluded.title, text = excluded.text,
       until_at = excluded.until_at, external_state = excluded.external_state, updated_at = now()
     returning id, (xmax = 0) as created, (select d from old) is distinct from ${fields} as changed`,
    [n.orgId, n.houseId, n.addressText, n.title, n.text, n.receivedAt, n.sourceKind, n.sourceId, n.untilAt, n.externalState],
  );
  return rows[0]!;
}
