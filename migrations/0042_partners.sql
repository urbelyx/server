-- Дома других организаций (владелец, 23.12.2026): справочник организаций, договорённости по видам работ и срокам,
-- история принадлежности дома, контакты и передача обращения. Данные не удаляются и не меняются.

create table core.partner_orgs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  title text not null check (length(title) between 1 and 200),
  -- Функции: управление домом, обслуживание, ресурсоснабжение, расчёты, подрядчик, прочее. Их может быть несколько;
  -- пусто — функция не подтверждена, и такая организация управляющей не считается.
  kinds text[] not null default '{}'
    check (cardinality(kinds) <= 6 and kinds <@ array['management', 'maintenance', 'supply', 'billing', 'contractor', 'other']),
  phone text check (length(phone) between 1 and 200),
  hours text check (length(hours) between 1 and 200),
  note text check (length(note) <= 1000),
  -- Разделы учётной системы с домами организации (начало адреса объекта до запятой, как в core.house_scope).
  sections text[] not null default '{}' check (cardinality(sections) <= 20),
  -- Телефон даётся жителям только после отметки «проверен».
  contact_checked_at timestamptz,
  contact_checked_by uuid,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  check (contact_checked_at is null or phone is not null)
);
create unique index partner_orgs_title on core.partner_orgs (org_id, lower(title));

-- Кто фактически обслуживает дома. Одна наша служба может стоять в договорённостях с несколькими организациями.
create table core.service_agreements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  -- null — наша организация: наша служба на своих домах.
  partner_id uuid,
  -- us — наша служба работает на этих домах; partner — работу делает партнёр.
  performer text not null check (performer in ('us', 'partner')),
  service_id uuid,
  houses text not null check (houses in ('partner', 'own', 'listed')),
  house_ids uuid[] not null default '{}',
  -- null — все виды работ.
  work_type_ids uuid[] check (cardinality(work_type_ids) > 0),
  emergency_only boolean not null default false,
  referral_allowed boolean not null default false,
  basis text not null check (length(basis) between 1 and 500),
  valid_from date not null,
  valid_to date,
  created_by uuid,
  created_at timestamptz not null default now(),
  ended_by uuid,
  foreign key (org_id, partner_id) references core.partner_orgs (org_id, id),
  foreign key (org_id, service_id) references core.services (org_id, id),
  check (valid_to is null or valid_to >= valid_from),
  check ((houses = 'listed') = (cardinality(house_ids) > 0)),
  check (performer = 'us' or service_id is null),
  check (performer = 'partner' or not referral_allowed),
  check (partner_id is not null or (performer = 'us' and service_id is not null and houses in ('own', 'listed')))
);
create index service_agreements_partner on core.service_agreements (org_id, partner_id);

-- Управляющая организация дома по решению диспетчера; кто там фактически работает — в core.service_agreements. Строки не переписываются: прежнему решению ставится конец.
create table core.house_owners (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  house_id uuid not null,
  kind text not null check (kind in ('own', 'partner')),
  partner_id uuid,
  basis text not null check (length(basis) between 1 and 500),
  valid_from timestamptz not null,
  valid_to timestamptz,
  created_by uuid,
  created_at timestamptz not null default clock_timestamp(),
  closed_by uuid,
  foreign key (org_id, house_id) references core.houses (org_id, id),
  foreign key (org_id, partner_id) references core.partner_orgs (org_id, id),
  check ((kind = 'partner') = (partner_id is not null)),
  check (valid_to is null or valid_to >= valid_from)
);
create unique index house_owners_one_open on core.house_owners (house_id) where valid_to is null;
create index house_owners_house on core.house_owners (house_id, valid_from desc);

-- Кому отдано обращение. Телефон и часы — такие, какие дали жителю в тот момент.
create table core.partner_referrals (
  task_id uuid primary key references core.tasks (id),
  org_id uuid not null references core.organizations (id),
  kind text not null check (kind in ('contacts', 'passed')),
  partner_id uuid not null,
  phone text,
  hours text,
  accepted_by text check (length(accepted_by) between 1 and 200),
  accepted_at timestamptz,
  note text check (length(note) <= 2000),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (org_id, partner_id) references core.partner_orgs (org_id, id),
  check (kind <> 'contacts' or phone is not null),
  check ((kind = 'passed') = (accepted_by is not null and accepted_at is not null))
);
create index partner_referrals_partner on core.partner_referrals (org_id, partner_id, created_at desc);

alter table core.partner_orgs enable row level security;
alter table core.partner_orgs force row level security;
create policy partner_orgs_own_org on core.partner_orgs
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
alter table core.service_agreements enable row level security;
alter table core.service_agreements force row level security;
create policy service_agreements_own_org on core.service_agreements
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
alter table core.house_owners enable row level security;
alter table core.house_owners force row level security;
create policy house_owners_own_org on core.house_owners
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
alter table core.partner_referrals enable row level security;
alter table core.partner_referrals force row level security;
create policy partner_referrals_own_org on core.partner_referrals
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Разделы, которые о принадлежности дома не говорят (у ИРКЦ «Район 3» — дополнительные квитанции).
alter table core.house_scope add column ignored_sections text[] not null default '{}' check (cardinality(ignored_sections) <= 20);

-- Запрет отдавать обычные заявки чужих домов в участки. Выключен: пока владелец не решил, всё идёт как раньше (23.12.2026).
alter table core.house_scope add column foreign_to_dispatcher boolean not null default false;

-- Новые итоги без ремонта: дали контакты; приняла другая организация. Прежние значения остаются.
alter table core.tasks drop constraint tasks_resolution_kind_check;
alter table core.tasks add constraint tasks_resolution_kind_check
  check (resolution_kind in ('consultation', 'solved_by_phone', 'contacts_given', 'passed_to_partner'));

-- Поле задачи «кому передала внешняя система» читается по номеру задачи.
create index calls_task on integration.calls (task_id) where task_id is not null;
