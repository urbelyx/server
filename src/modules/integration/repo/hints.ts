// Правила расшифровки ручной темы оператора (integration.topic_hints), по порядку.
import type { Queryable } from '../../../db/pool.ts';

export interface TopicHint {
  pattern: string;
  label: string;
  workTypeId: string | null;
}

export async function listTopicHints(db: Queryable): Promise<TopicHint[]> {
  const { rows } = await db.query<TopicHint>(
    `select pattern, label, work_type_id as "workTypeId" from integration.topic_hints order by position`,
  );
  return rows;
}

export async function replaceTopicHints(db: Queryable, orgId: string, items: TopicHint[]): Promise<void> {
  await db.query(`delete from integration.topic_hints`);
  await db.query(
    `insert into integration.topic_hints (org_id, position, pattern, label, work_type_id)
     select $1, x.pos - 1, x.pattern, x.label, x.wt
     from unnest($2::text[], $3::text[], $4::uuid[]) with ordinality as x(pattern, label, wt, pos)`,
    [orgId, items.map((i) => i.pattern), items.map((i) => i.label), items.map((i) => i.workTypeId ?? null)],
  );
}
