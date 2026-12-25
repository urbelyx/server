import type { Queryable } from '../../../db/pool.ts';

/**
 * Адреса, которые система уже знает о жителе, последние — первыми: прежние заявки, адрес из разговора с ботом и подтверждённые
 * лицевые счета (accounts — галочка организации). Там ли опасность, неизвестно: это подсказка диспетчеру, пока житель не ответил.
 */
export async function knownPlaces(db: Queryable, residentId: string, accounts: boolean): Promise<string[]> {
  const { rows } = await db.query<{ text: string; premise: string | null }>(
    `with seen as (
       select t.address->>'text' as text, nullif(btrim(t.address->>'premise'), '') as premise, l.created_at as at
       from channel.task_links l join core.tasks t on t.id = l.task_id where l.resident_id = $1 and t.house_id is not null
       union all
       select r.last_address->>'text', null, r.updated_at from channel.residents r where r.id = $1
       union all
       select h.address->>'text', nullif(btrim(a.premise), ''), '-infinity' from channel.account_links k
       join integration.accounts a on a.connector = k.connector and a.external_id = k.account_external_id
       join core.house_links hl on hl.connector = a.connector and hl.external_id = a.house_external_id
       join core.houses h on h.id = hl.house_id
       where $2 and k.resident_id = $1 and k.status = 'confirmed')
     select text, premise from seen where text <> '' group by text, premise order by max(at) desc, text, premise limit 6`,
    [residentId, accounts]);
  // Дом без квартиры лишний, если тот же дом известен с квартирой.
  const exact = rows.filter((r) => r.premise || !rows.some((x) => x.premise && x.text === r.text));
  return exact.slice(0, 3).map((r) => (r.premise ? `${r.text}, ${/^кв/iu.test(r.premise) ? r.premise : `кв. ${r.premise}`}` : r.text));
}
