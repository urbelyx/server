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
  /** Передача важнее участка дома (Аварийная, Электрослужба). */
  priority?: boolean;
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
    `select connector, routed_to as "routedTo", service_id as "serviceId", priority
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
    `insert into integration.route_codes (org_id, connector, routed_to, service_id, priority)
     select $1, x.connector, x.code, x.target, x.priority
     from unnest($2::text[], $3::text[], $4::uuid[], $5::boolean[]) as x(connector, code, target, priority)`,
    [orgId, items.map((i) => i.connector), items.map((i) => i.routedTo), items.map((i) => i.serviceId),
      items.map((i) => i.priority ?? false)],
  );
}

export async function workTypeForTopic(db: Queryable, connector: string, topicCode: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select work_type_id as id from integration.topic_codes where connector = $1 and lower(btrim(topic_code)) = lower(btrim($2))`,
    [connector, topicCode],
  );
  return rows[0]?.id ?? null;
}

export async function routeFor(db: Queryable, connector: string, routedTo: string): Promise<{ serviceId: string; priority: boolean } | null> {
  const { rows } = await db.query<{ serviceId: string; priority: boolean }>(
    `select service_id as "serviceId", priority from integration.route_codes where connector = $1 and routed_to = $2`,
    [connector, routedTo],
  );
  return rows[0] ?? null;
}

export interface UnknownTopic {
  connector: string;
  topicCode: string;
  topicText: string | null;
  calls: number;
  openTasks: number;
  lastAt: string;
}

/** Темы обращений, которых нет в словаре (без учёта регистра и крайних пробелов), самые частые сверху. */
export async function listUnknownTopics(db: Queryable): Promise<UnknownTopic[]> {
  const { rows } = await db.query<UnknownTopic>(
    `select c.connector, min(c.topic_code) as "topicCode",
       max(t.title) filter (where t.work_type_id is null) as "topicText",
       count(*)::int as calls,
       count(*) filter (where t.work_type_id is null and t.status in ('new', 'assigned', 'in_progress'))::int as "openTasks",
       max(c.received_at) as "lastAt"
     from integration.calls c
     left join core.tasks t on t.id = c.task_id
     where not exists (select 1 from integration.topic_codes tc
                       where tc.connector = c.connector and lower(btrim(tc.topic_code)) = lower(btrim(c.topic_code)))
     group by c.connector, lower(btrim(c.topic_code))
     order by calls desc, "topicCode" limit 500`,
  );
  return rows;
}

export interface ToClassify {
  taskId: string;
  workTypeId: string;
  connector: string;
  routedTo: string | null;
  houseId: string | null;
  text: string | null;
  /** Обращение раньше границы «тихих» задач. */
  quiet: boolean;
}

/** Задачи в очереди без вида работ, тема которых теперь есть в словаре, — с тем, что нужно для службы и уточнения. */
export async function tasksToClassify(db: Queryable, quietBefore: string | null): Promise<ToClassify[]> {
  const { rows } = await db.query<ToClassify>(
    `select t.id as "taskId", tc.work_type_id as "workTypeId", c.connector, c.routed_to as "routedTo",
       t.house_id as "houseId", t.description as text,
       coalesce(t.received_at < $1::timestamptz, false) as quiet
     from integration.calls c
     join core.tasks t on t.id = c.task_id and t.status = 'new' and t.work_type_id is null
     join integration.topic_codes tc on tc.connector = c.connector and lower(btrim(tc.topic_code)) = lower(btrim(c.topic_code))
     order by t.received_at, t.id`,
    [quietBefore],
  );
  return rows;
}
