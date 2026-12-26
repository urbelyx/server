// Поля задачи о сигналах: опасность, разбор, ожидание приёмки. Имена — подзапросами, как в остальном списке полей.
import { EMERGENCY_NOW } from '../../dangers/index.ts';

export interface ReviewState {
  level: 'waiting' | 'reminded' | 'digest';
  responsible: { id: string; name: string }[];
}

// Сроки приёмки — по пометке, а не по идущей аварии: принять можно только после «Авария устранена», и аварийная работа остаётся аварийной.
const REVIEW = `case when core.tasks.status = 'done' then coalesce((
    select json_build_object(
      'level', case when now() >= core.tasks.done_at + make_interval(hours => coalesce((
          select case when core.tasks.emergency_group is not null or core.tasks.hazard is not null
                      then (o.signal_rules->>'reviewEmergencyDigestHours')::int else (o.signal_rules->>'reviewDigestHours')::int end
          from core.org_settings o where o.org_id = core.tasks.org_id),
          case when core.tasks.emergency_group is not null or core.tasks.hazard is not null then 12 else 72 end))
        then 'digest' when s.step >= 1 then 'reminded' else 'waiting' end,
      'responsible', coalesce((
        select json_agg(json_build_object('id', p.id, 'name', p.name) order by p.name)
        from core.people p where p.id in (select r.person_id from core.signal_recipients r where r.signal_id = s.id)), '[]'::json))
    from core.signals s where s.task_id = core.tasks.id and s.kind = 'review' and s.ended_at is null),
    json_build_object('level', 'waiting', 'responsible', '[]'::json)) end`;

/**
 * Точный вид самой страшной опасности: незаконченной, а если их не осталось — бывшей. В самой заявке он прежними словами: их знает
 * предыдущая версия ядра. Записи может и не быть: обращение из прошлого людей не зовёт, но пометка остаётся.
 */
const HAZARD = `case when core.tasks.hazard is not null then coalesce((
    select d.kind from core.danger_reports r join core.dangers d on d.id = r.danger_id join core.danger_kinds k on k.code = d.kind
    where r.task_id = core.tasks.id and r.left_at is null and d.kind <> 'requests' order by d.ended_at is not null, k.rank limit 1), core.tasks.hazard) end`;

export const SIGNAL_FIELDS = `${HAZARD} as hazard, ${EMERGENCY_NOW('core.tasks')} as emergency, original_text as "originalText", original_topic as "originalTopic",
  exists (select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null and s.confirmed_at is not null
    and s.subject_id = coalesce(core.tasks.emergency_group, core.tasks.id)) as "emergencyConfirmed",
  case when triage_by is not null then json_build_object('by', json_build_object('id', triage_by,
    'name', (select p.name from core.people p where p.id = triage_by)), 'at', triage_at) end as triage,
  done_at as "doneAt", ${REVIEW} as review`;
