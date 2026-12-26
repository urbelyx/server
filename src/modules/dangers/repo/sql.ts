// Условия и выборки об опасностях для чужих запросов: заявок и сигналов. t — заявка. Начинать с опасностей, а не с заявок:
// незаконченных опасностей единицы, заявок за годы — десятки тысяч.
import { EMERGENCY } from '../../hazard/index.ts';

/** О заявке x говорит незаконченная опасность. */
export const IN_DANGER = (x = 't') => `exists (select 1 from core.danger_reports ir join core.dangers id on id.id = ir.danger_id
  where ir.task_id = ${x}.id and ir.left_at is null and id.ended_at is null)`;

/**
 * Заявку t ведёт идущий аварийный сигнал: о ней говорит незаконченная опасность или она присоединена к аварии молча. Свою опасность
 * уже закончил человек — дальше она идёт обычным порядком, даже если у соседей по аварии опасность ещё есть.
 */
export const UNDER_ALARM = `(${EMERGENCY.URGENT} and ${EMERGENCY.OPEN_SIGNAL}
  and (${IN_DANGER()} or not exists (select 1 from core.danger_reports ar where ar.task_id = t.id)))`;

/**
 * По заявке x авария идёт сейчас — единственное условие, по которому её показывают аварией и ведут аварийным порядком. Пометки
 * (emergency_group, hazard) для этого не годятся: они остаются и после «Авария устранена». Опасность не закончена — идёт. Свои опасности
 * были, но закончились, — позади, даже если у соседей по аварии ещё нет. Своих не было (присоединена молча, пометка из прошлого) —
 * идёт, пока общую аварию не отметили устранённой.
 */
export const EMERGENCY_NOW = (x = 't') => `((${x}.emergency_group is not null or ${x}.hazard is not null)
  and ${x}.status in ('new', 'assigned', 'in_progress', 'done') and not ${x}.quiet
  and (${IN_DANGER(x)} or (not exists (select 1 from core.danger_reports nr where nr.task_id = ${x}.id)
    and (not ${EMERGENCY.RESOLVED(x)} or exists (select 1 from core.signals ns where ns.kind = 'emergency' and ns.ended_at is null
      and ns.subject_id = coalesce(${x}.emergency_group, ${x}.id))))))`;

/** Незаконченные опасности и обращения о них: строка на каждое обращение. */
export const HELD = `(select d.id, d.kind, d.found_at, d.last_at, d.alert_at, d.untold, d.repeat_at, r.id as report_id, r.task_id
  from core.dangers d join core.danger_reports r on r.danger_id = d.id and r.left_at is null where d.ended_at is null)`;

/** То же с заявками t, которые ещё не закрыты: по ним и живёт аварийный сигнал. Сколько дней заявке, не важно. */
export const LIVE_HELD = `${HELD} h join core.tasks t on t.id = h.task_id and ${EMERGENCY.LIVE}`;
/** Предмет сигнала заявки t: группа или она сама. */
export const SUBJECT = 'coalesce(t.emergency_group, t.id)';
