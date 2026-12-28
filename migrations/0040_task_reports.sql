-- Отчёты с телефона, которые нельзя потерять (договор 0.38.0): заявку изменили, передали или отменили без сети.
-- Только добавления: одна таблица и необязательные поля. Прежние данные не меняются.
create table core.task_reports (
  -- Номер создаёт телефон: повторная отправка не создаёт второй отчёт.
  id uuid primary key,
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  author_id uuid not null,
  -- Служба автора, когда заявка была у него.
  service_id uuid not null references core.services (id),
  -- Запись журнала о назначении, по которому сдан отчёт (нет записи — номер задачи).
  assignment_id uuid not null,
  -- Исправления после отказа — новые версии той же цепочки; прежние строки не меняются.
  chain_id uuid not null,
  revision integer not null check (revision > 0),
  content_hash text not null,
  text text check (length(text) <= 2000),
  field_result jsonb,
  photo_ids uuid[] not null default '{}' check (cardinality(photo_ids) <= 20),
  seen jsonb,
  changes jsonb not null default '[]',
  state text not null check (state in ('uploading', 'awaiting_worker', 'awaiting_review', 'accepted', 'rejected', 'submitted', 'replaced')),
  -- Чьим ответственным передан на разбор: сменилась служба заявки — передать новым.
  review_service_id uuid references core.services (id),
  hold_reason text check (hold_reason in ('content_changed', 'other_work', 'reassigned', 'transferred', 'cancelled', 'closed', 'already_done')),
  other_work text check (length(other_work) <= 2000),
  -- Первые три времени сообщил телефон, остальные — часы сервера.
  performed_at timestamptz not null,
  composed_at timestamptz not null,
  sent_at timestamptz not null,
  received_at timestamptz not null default now(),
  photos_at timestamptz,
  confirmed_at timestamptz,
  opinion text check (length(opinion) <= 1000),
  opinion_by uuid,
  opinion_at timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (length(decision_note) <= 500),
  current_work text check (current_work in ('close', 'continue')),
  unique (chain_id, revision),
  foreign key (org_id, author_id) references core.people (org_id, id)
);
-- Одно назначение — один действующий отчёт, даже при одновременной отправке с двух телефонов.
create unique index task_reports_one_live on core.task_reports (task_id, author_id, assignment_id)
  where state not in ('rejected', 'replaced');
create index task_reports_task on core.task_reports (task_id, received_at);
create index task_reports_author on core.task_reports (author_id, received_at);
create index task_reports_waiting on core.task_reports (org_id, received_at)
  where state in ('uploading', 'awaiting_worker', 'awaiting_review');
alter table core.task_reports enable row level security;
alter table core.task_reports force row level security;
create policy task_reports_own_org on core.task_reports
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Фото отчёта: без ссылки снимки одного работника попали бы в отчёт другого.
alter table core.task_photos add column report_id uuid references core.task_reports (id);

-- Когда работа сделана, когда составлен отчёт и когда отправлен (по часам телефона).
alter table core.task_notes add column report_id uuid references core.task_reports (id);
alter table core.task_notes add column performed_at timestamptz;
alter table core.task_notes add column composed_at timestamptz;
alter table core.task_notes add column sent_at timestamptz;
