// Словари ядра: тема обращения → вид работ, код службы внешней системы → наша служба.
import type { Queryable } from '../../../db/pool.ts';

export interface TopicCode {
  connector: string;
  topicCode: string;
  workTypeId: string;
}

export interface RouteCode {
  connector: string;
  routedTo: string;
  serviceId: string;
}

export async function listTopicCodes(db: Queryable): Promise<TopicCode[]> {
  const { rows } = await db.query<TopicCode>(
    `select connector, topic_code as "topicCode", work_type_id as "workTypeId"
     from integration.topic_codes order by connector, topic_code`,
  );
  return rows;
}

export async function listRouteCodes(db: Queryable): Promise<RouteCode[]> {
  const { rows } = await db.query<RouteCode>(
    `select connector, routed_to as "routedTo", service_id as "serviceId"
     from integration.route_codes order by connector, routed_to`,
  );
  return rows;
}

/** Заменить словарь организации целиком (строки других организаций закрыты правилом строк). */
export async function replaceTopicCodes(db: Queryable, orgId: string, items: TopicCode[]): Promise<void> {
  await db.query(`delete from integration.topic_codes`);
  await db.query(
    `insert into integration.topic_codes (org_id, connector, topic_code, work_type_id)
     select $1, x.connector, x.code, x.target from unnest($2::text[], $3::text[], $4::uuid[]) as x(connector, code, target)`,
    [orgId, items.map((i) => i.connector), items.map((i) => i.topicCode), items.map((i) => i.workTypeId)],
  );
}

export async function replaceRouteCodes(db: Queryable, orgId: string, items: RouteCode[]): Promise<void> {
  await db.query(`delete from integration.route_codes`);
  await db.query(
    `insert into integration.route_codes (org_id, connector, routed_to, service_id)
     select $1, x.connector, x.code, x.target from unnest($2::text[], $3::text[], $4::uuid[]) as x(connector, code, target)`,
    [orgId, items.map((i) => i.connector), items.map((i) => i.routedTo), items.map((i) => i.serviceId)],
  );
}

export async function workTypeForTopic(db: Queryable, connector: string, topicCode: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select work_type_id as id from integration.topic_codes where connector = $1 and lower(btrim(topic_code)) = lower(btrim($2))`,
    [connector, topicCode],
  );
  return rows[0]?.id ?? null;
}

export async function serviceForRoute(db: Queryable, connector: string, routedTo: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select service_id as id from integration.route_codes where connector = $1 and routed_to = $2`,
    [connector, routedTo],
  );
  return rows[0]?.id ?? null;
}
