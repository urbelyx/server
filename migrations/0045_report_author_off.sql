-- Отчёт сотрудника, которого отключили во время отправки (договор 0.43.0, решение владельца 23.12.2026).
-- Только два новых допустимых значения: причина «сотрудник отключён» и итог «назначена повторная проверка».
-- Прежние строки не меняются. Откат ядра: прежняя версия этих значений не знает.
alter table core.task_reports drop constraint task_reports_state_check;
alter table core.task_reports add constraint task_reports_state_check
  check (state in ('uploading', 'awaiting_worker', 'awaiting_review', 'accepted', 'rejected', 'submitted', 'replaced', 'recheck'));
alter table core.task_reports drop constraint task_reports_hold_reason_check;
alter table core.task_reports add constraint task_reports_hold_reason_check
  check (hold_reason in ('content_changed', 'other_work', 'reassigned', 'transferred', 'cancelled', 'closed', 'already_done', 'author_off'));
