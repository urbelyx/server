// Что ядро уже учло из внешней записи, по которой есть заявка: отпечатки в журнале, самих слов там нет.
import type { Queryable } from '../../../db/pool.ts';

/** Отпечаток текста внешней записи, который ядро уже учло; null — запись с тех пор не меняли. */
export async function seenSourceText(db: Queryable, taskId: string): Promise<string | null> {
  const { rows } = await db.query<{ seen: string }>(
    `select details->>'sourceText' as seen from audit.journal
     where object_type = 'task' and object_id = $1 and action = 'tasks.edit' and details ? 'sourceText'
     order by created_at desc, id desc limit 1`, [taskId]);
  return rows[0]?.seen ?? null;
}

/** Правка адреса заявки: что стояло до неё; source — отпечаток адреса внешней записи, если правка пришла оттуда. */
export interface AddressEdit {
  from: string | null;
  source: string | null;
}

export async function addressEdits(db: Queryable, taskId: string): Promise<AddressEdit[]> {
  const { rows } = await db.query<AddressEdit>(
    `select c.value->>'from' as "from", j.details->>'sourcePlace' as source from audit.journal j
       left join lateral jsonb_array_elements(j.details->'changes') c on c.value->>'field' = 'address'
     where j.object_type = 'task' and j.object_id = $1 and j.action = 'tasks.edit' and (c.value is not null or j.details ? 'sourcePlace')
     order by j.created_at, j.id`, [taskId]);
  return rows;
}

/** Адрес заявки указал или исправил сотрудник, а не бот и не внешняя система: его слово последнее. */
export async function placedByStaff(db: Queryable, taskId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from audit.journal j join core.people p on p.id = j.actor_id
     where j.object_type = 'task' and j.object_id = $1 and j.action = 'tasks.edit' and j.details->'changes' @> '[{"field": "address"}]' limit 1`, [taskId]);
  return (rowCount ?? 0) > 0;
}

/** Телефон исправили во внешней записи. Открытая карточка от этого не устаревает: версия прежняя. */
export async function setPhone(db: Queryable, id: string, phone: string | null): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.tasks set applicant_phone = $2, updated_at = now()
     where id = $1 and status not in ('closed', 'cancelled') and $2::text is not null and applicant_phone is distinct from $2`, [id, phone]);
  return (rowCount ?? 0) > 0;
}

/** Описание дополнила сама программа: версия прежняя, открытая карточка не устаревает. */
export async function setDescription(db: Queryable, id: string, description: string): Promise<void> {
  await db.query(`update core.tasks set description = $2, updated_at = now() where id = $1`, [id, description]);
}

/** Когда из этой внешней системы пришло первое обращение: раньше — загруженная при подключении история. */
export async function firstCallAt(db: Queryable, connector: string): Promise<Date | null> {
  const { rows } = await db.query<{ at: Date }>(
    `select created_at as at from core.tasks where source_kind = 'call' and starts_with(source_external_id, $1) order by created_at limit 1`, [`${connector}:`]);
  return rows[0]?.at ?? null;
}
