-- Виды работ с примерным сроком: из них считается срок задачи.
create table core.work_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  code text not null check (code ~ '^[a-z0-9_]{1,50}$'),
  title text not null check (length(title) between 1 and 200),
  due_minutes integer not null check (due_minutes between 1 and 525600),
  service_id uuid,
  notification boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, code),
  unique (org_id, id),
  foreign key (org_id, service_id) references core.services (org_id, id)
);

alter table core.work_types enable row level security;
alter table core.work_types force row level security;
create policy work_types_own_org on core.work_types
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
