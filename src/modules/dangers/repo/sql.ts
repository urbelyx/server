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

/** Незаконченные опасности и обращения о них: строка на каждое обращение. */
export const HELD = `(select d.id, d.kind, d.found_at, d.last_at, d.alert_at, d.untold, d.repeat_at, r.id as report_id, r.task_id
  from core.dangers d join core.danger_reports r on r.danger_id = d.id and r.left_at is null where d.ended_at is null)`;

/** То же с заявками t, которые ещё не закрыты: по ним и живёт аварийный сигнал. Сколько дней заявке, не важно. */
export const LIVE_HELD = `${HELD} h join core.tasks t on t.id = h.task_id and ${EMERGENCY.LIVE}`;
/** Предмет сигнала заявки t: группа или она сама. */
export const SUBJECT = 'coalesce(t.emergency_group, t.id)';
