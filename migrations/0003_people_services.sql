-- Службы, сотрудники, их места в службах и график дежурств. Всё с номером организации и правилом строк.
create table core.services (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  title text not null check (length(title) between 1 and 200),
  delivery_mode text not null check (delivery_mode in ('on_duty', 'via_master', 'manual')),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, title),
  unique (org_id, id)
);
create unique index services_one_default on core.services (org_id) where is_default;

create table core.people (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  name text not null check (length(name) between 1 and 200),
  phone text check (length(phone) <= 32),
  login_subject text check (length(login_subject) <= 200),
  roles text[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, login_subject),
  unique (org_id, id)
);

create table core.service_members (
  org_id uuid not null,
  person_id uuid not null,
  service_id uuid not null,
  position text not null check (position in ('worker', 'master', 'chief')),
  primary key (person_id, service_id),
  foreign key (org_id, person_id) references core.people (org_id, id),
  foreign key (org_id, service_id) references core.services (org_id, id)
);
create index service_members_service on core.service_members (service_id);

create table core.duty_shifts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  service_id uuid not null,
  person_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at and ends_at - starts_at <= interval '7 days'),
  foreign key (org_id, service_id) references core.services (org_id, id),
  foreign key (person_id, service_id) references core.service_members (person_id, service_id)
);
create index duty_shifts_service_time on core.duty_shifts (service_id, starts_at, ends_at);

alter table core.services enable row level security;
alter table core.services force row level security;
create policy services_own_org on core.services
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table core.people enable row level security;
alter table core.people force row level security;
create policy people_own_org on core.people
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table core.service_members enable row level security;
alter table core.service_members force row level security;
create policy service_members_own_org on core.service_members
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table core.duty_shifts enable row level security;
alter table core.duty_shifts force row level security;
create policy duty_shifts_own_org on core.duty_shifts
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
