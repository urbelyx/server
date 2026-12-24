// Условия «по задаче идёт авария» — одни и те же для сигналов и для приёмки работы. t — задача, o — её организация.
// Лежат здесь, а не в заявках: заявки сами открывают сигналы, и взаимная ссылка модулей не дала бы ядру запуститься.
import { journalOf } from '../../db/journal-of.ts';

/**
 * Авария длится, пока её не закончит человек: устранил, решил «не авария», закрыл или отменил заявку.
 * Отчёт исполнителя сигнал не снимает, даже если опасность была известна до него: сданное ещё никто не проверил.
 */
export const LIVE = `(t.status in ('new', 'assigned', 'in_progress', 'done') and not t.quiet)`;
export const URGENT = `(t.emergency_group is not null or t.hazard is not null)`;

/** Человек отметил эту аварию устранённой. Пометка на задаче осталась — это история; новая опасность выводит её в новую группу. */
export const RESOLVED = (x = 't') => `exists (select 1 from core.signals z where z.kind = 'emergency' and z.end_reason = 'resolved'
  and z.subject_id = coalesce(${x}.emergency_group, ${x}.id))`;

/** Запись, пришедшая из внешней системы с опозданием больше суток, аварией «сейчас» не считается. */
const fresh = (now: string) => `t.received_at > ${now} - interval '24 hours'`;
/** Опасность дописал человек в уже созданную заявку: она случилась сейчас, сколько бы дней ни было самой заявке. */
const added = (now: string) => `exists (select 1 from ${journalOf('task', 't.id')} j
  where j.action <> 'tasks.created' and j.details ? 'hazard' and j.created_at > ${now} - interval '24 hours')`;

/** Причина открыть аварийный сигнал. */
export const OPENS = (now: string) =>
  `(${LIVE} and ${URGENT} and not ${RESOLVED()} and ((t.created_at >= o.signals_since and ${fresh(now)}) or ${added(now)}))`;

export const OPEN_SIGNAL = `exists (select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null
  and s.subject_id = coalesce(t.emergency_group, t.id))`;
