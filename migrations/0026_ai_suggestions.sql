-- Подсказки помощника к задачам (галочка aiSuggestions) и учётка помощника (роль ключа assistant). Только добавления:
-- проверка роли ключа подключения расширяется (старые значения остаются допустимыми).
alter table auth.agent_keys drop constraint agent_keys_role_check;
alter table auth.agent_keys add constraint agent_keys_role_check check (role in ('agent', 'messenger', 'assistant'));

create table core.task_suggestions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  kind text not null check (kind in ('work_type')),
  work_type_id uuid not null references core.work_types (id),
  from_work_type_id uuid references core.work_types (id),
  reason text check (length(reason) <= 300),
  status text not null default 'proposed' check (status in ('proposed', 'accepted', 'rejected', 'outdated')),
  proposed_by uuid,
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  unique (task_id, kind, work_type_id)
);
create index task_suggestions_open on core.task_suggestions (org_id, created_at) where status = 'proposed';
alter table core.task_suggestions enable row level security;
alter table core.task_suggestions force row level security;
create policy task_suggestions_own_org on core.task_suggestions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
