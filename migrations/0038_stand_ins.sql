-- Замещение начальника службы и поручение приёмки мастеру (решения владельца 23.12). Только добавления.
-- Записи не удаляются и не переписываются: это история назначений; досрочное прекращение — отметкой.
create table core.stand_ins (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  service_id uuid not null,
  person_id uuid not null,
  kind text not null check (kind in ('deputy', 'acceptance')),
  starts_at timestamptz not null,
  ends_at timestamptz,
  reason text not null check (length(reason) between 1 and 200),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  ended_by uuid,
  end_reason text check (length(end_reason) between 1 and 200),
  check (ends_at is null or ends_at > starts_at),
  check ((ended_at is null) = (ended_by is null) and (ended_at is null) = (end_reason is null)),
  foreign key (org_id, service_id) references core.services (org_id, id),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index stand_ins_service on core.stand_ins (service_id, created_at desc);
create index stand_ins_person on core.stand_ins (person_id) where ended_at is null;

-- Утверждённый порядок замещения: первый доступный замещает при внезапном отсутствии начальника.
create table core.deputy_order (
  org_id uuid not null,
  service_id uuid not null,
  person_id uuid not null,
  rank integer not null check (rank between 1 and 20),
  primary key (service_id, person_id),
  unique (service_id, rank),
  foreign key (org_id, service_id) references core.services (org_id, id),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index deputy_order_person on core.deputy_order (person_id);

alter table core.stand_ins enable row level security;
alter table core.stand_ins force row level security;
create policy stand_ins_own_org on core.stand_ins
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table core.deputy_order enable row level security;
alter table core.deputy_order force row level security;
create policy deputy_order_own_org on core.deputy_order
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
