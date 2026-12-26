-- Именные полномочия всех модулей: замещение начальника, поручение приёмки и другие виды из rights/stand-ins.yaml
-- договора (решения владельца 23.12). Отдельных таблиц прав модули не заводят. Только добавления.
-- Записи не удаляются и не переписываются: это история назначений; досрочное прекращение — отметкой.
create table core.delegations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  -- Пусто — вся организация. Замещение и приёмка бывают только в службе.
  service_id uuid,
  person_id uuid not null,
  kind text not null check (kind ~ '^[a-z][a-z0-9_.]{1,63}$'),
  -- Разрешено передать заместителю начальника на время замещения; на всю организацию — никогда.
  to_deputy boolean not null default false,
  starts_at timestamptz not null,
  ends_at timestamptz,
  reason text not null check (length(reason) between 1 and 200),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  ended_by uuid,
  end_reason text check (length(end_reason) between 1 and 200),
  check (service_id is not null or kind not in ('deputy', 'acceptance')),
  check (service_id is not null or not to_deputy),
  check (ends_at is null or ends_at > starts_at),
  check ((ended_at is null) = (ended_by is null) and (ended_at is null) = (end_reason is null)),
  foreign key (org_id, service_id) references core.services (org_id, id),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index delegations_service on core.delegations (service_id, created_at desc);
create index delegations_person on core.delegations (person_id) where ended_at is null;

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

alter table core.delegations enable row level security;
alter table core.delegations force row level security;
create policy delegations_own_org on core.delegations
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table core.deputy_order enable row level security;
alter table core.deputy_order force row level security;
create policy deputy_order_own_org on core.deputy_order
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
