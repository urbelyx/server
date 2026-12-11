-- Единая задача: звонки, сообщения и ручные задачи в одном списке.
create table core.tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  work_type_id uuid,
  title text not null check (length(title) between 1 and 500),
  description text check (length(description) <= 2000),
  address jsonb not null,
  applicant_phone text check (length(applicant_phone) <= 32),
  service_id uuid not null,
  status text not null check (status in ('new', 'assigned', 'in_progress', 'done', 'closed', 'cancelled')),
  source_kind text not null check (source_kind in ('manual', 'call', 'messenger')),
  source_external_id text,
  assignee_id uuid,
  needs_attention boolean not null default false,
  attention_reason text,
  due_at timestamptz not null,
  external_due_at timestamptz,
  external_state text check (length(external_state) <= 64),
  result_note text check (length(result_note) <= 2000),
  cancel_reason text check (length(cancel_reason) <= 500),
  received_at timestamptz not null default now(),
  emergency_group uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  foreign key (org_id, work_type_id) references core.work_types (org_id, id),
  foreign key (org_id, service_id) references core.services (org_id, id),
  foreign key (org_id, assignee_id) references core.people (org_id, id),
  check (status not in ('assigned', 'in_progress', 'done') or assignee_id is not null)
);
create unique index tasks_source_once on core.tasks (org_id, source_kind, source_external_id)
  where source_external_id is not null;
create index tasks_org_created on core.tasks (org_id, created_at desc, id desc);
create index tasks_service_status on core.tasks (service_id, status);
create index tasks_assignee_status on core.tasks (assignee_id, status);
create index tasks_house_received on core.tasks ((address->>'houseId'), received_at) where address->>'houseId' is not null;

alter table core.tasks enable row level security;
alter table core.tasks force row level security;
create policy tasks_own_org on core.tasks
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
