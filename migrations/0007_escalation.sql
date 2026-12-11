-- Подъём задачи к начальству: настройки службы и уровень у задачи. Только новые поля.
alter table core.services add column not_taken_minutes integer default 30
  check (not_taken_minutes between 1 and 10080);
alter table core.services add column director_after_minutes integer default 1440
  check (director_after_minutes between 1 and 43200);

alter table core.tasks add column escalation_level smallint not null default 0
  check (escalation_level between 0 and 3);
alter table core.tasks add column escalated_at timestamptz;
alter table core.tasks add column started_at timestamptz;

create index tasks_open_due on core.tasks (org_id, due_at)
  where status in ('new', 'assigned', 'in_progress');
