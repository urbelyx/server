// Аварийные заявки, сменившие службу или получившие адрес: по журналу, чтобы не важно было, чем их изменили — передачей, видом работ,
// правкой диспетчера или ответом жителя боту.
import type { Queryable } from '../../../db/pool.ts';
import { lockSignal, type SignalRow } from './signals.ts';

export interface Moved {
  signal: SignalRow;
  /** Записи журнала о смене службы и о новом адресе, которые ещё не разобраны. */
  entryIds: string[];
  /** Службы, куда заявки пришли и где они сейчас. */
  serviceIds: string[];
  /** Адреса у заявки не было, и вот он назван. */
  placed: boolean;
  /** Кто это сделал: ему сообщать не о чем. */
  actorIds: string[];
}

/** Разобранное отмечено в журнале самого сигнала (signals.moved), поэтому ничего не теряется и не сообщается дважды. */
export async function lockMoved(db: Queryable): Promise<Moved[]> {
  const { rows } = await db.query<Omit<Moved, 'signal'> & { id: string }>(
    `select s.id, array_agg(distinct j.id) as "entryIds", array_agg(distinct j.actor_id) filter (where j.actor_id is not null) as "actorIds",
       array_agg(distinct t.service_id) filter (where t.service_id::text = j.details->>'serviceId' and t.status in ('new', 'assigned', 'in_progress')) as "serviceIds",
       bool_or(j.details ? 'placed') as placed
     from core.signals s
     join core.tasks t on coalesce(t.emergency_group, t.id) = s.subject_id
     join audit.journal j on j.object_type = 'task' and j.object_id = t.id::text
     where s.kind = 'emergency' and s.ended_at is null and j.created_at > s.opened_at
       and j.action in ('tasks.transfer', 'tasks.classify', 'tasks.edit') and (j.details->>'serviceId' <> j.details->>'fromServiceId' or j.details ? 'placed')
       and not exists (select 1 from audit.journal d where d.object_type = 'signal' and d.object_id = s.id::text
         and d.action = 'signals.moved' and d.details->'entryIds' ? j.id::text)
     group by s.id`);
  const list: Moved[] = [];
  for (const { id, ...r } of rows) {
    const signal = await lockSignal(db, id);
    if (signal && !signal.endedAt) list.push({ signal, entryIds: r.entryIds, serviceIds: r.serviceIds ?? [], placed: r.placed, actorIds: r.actorIds ?? [] });
  }
  return list;
}

/** Прежний ответственный заявкой не распоряжается: приём снят, ступень та же, срок следующей — от этой минуты. */
export async function dropAcceptance(db: Queryable, id: string, nextAt: Date): Promise<void> {
  await db.query(
    `update core.signals set accepted_by = null, accepted_at = null, accepted_on_duty = false, handover_from = null, next_at = $2 where id = $1`,
    [id, nextAt.toISOString()]);
}

/** Ещё одно обращение на той же ступени: ни ступень, ни срок, ни прибавившиеся обращения не меняются. */
export async function extraRound(db: Queryable, id: string): Promise<number> {
  const { rows } = await db.query<{ round: number }>(`update core.signals set round = round + 1 where id = $1 returning round`, [id]);
  return rows[0]!.round;
}
