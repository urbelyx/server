-- Записи к задаче: промежуточные отчёты исполнителя, отчёты о выполнении (каждая попытка) и причины возврата.
-- Только добавления.
create table core.task_notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  author_id uuid,
  kind text not null check (kind in ('progress', 'complete', 'return')),
  text text not null check (length(text) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index task_notes_task on core.task_notes (task_id, created_at);
alter table core.task_notes enable row level security;
alter table core.task_notes force row level security;
create policy task_notes_own_org on core.task_notes
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
