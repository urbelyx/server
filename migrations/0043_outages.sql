-- Единый реестр отключений (решения владельца 23.12). Только добавления.
-- Записи не удаляются: ошибочная отменяется, история изменений — в журнале.
create table core.outages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  version integer not null default 1,
  resource text not null check (resource in ('cold_water', 'hot_water', 'heating', 'electricity', 'gas')),
  kind text not null check (kind in ('planned', 'emergency')),
  state text not null default 'draft' check (state in ('draft', 'confirmed', 'finished', 'cancelled')),
  reason text not null check (length(reason) between 1 and 500),
  -- production (ПТО) и metering (приборы учёта) — место для будущих подключений.
  source_kind text not null
    check (source_kind in ('dispatcher', 'accounting', 'resident', 'supplier', 'production', 'metering', 'other')),
  source_note text check (length(source_note) between 1 and 300),
  service_id uuid not null,
  planned_start_at timestamptz,
  actual_start_at timestamptz,
  planned_end_at timestamptz,
  actual_end_at timestamptz,
  notice_id uuid references core.house_notices (id),
  registered_by uuid not null,
  registered_at timestamptz not null default now(),
  confirmed_by uuid,
  confirmed_at timestamptz,
  finished_by uuid,
  finished_at timestamptz,
  cancel_reason text check (length(cancel_reason) between 1 and 500),
  -- С какого момента ждём уточнения: срок прошёл или долго неизвестен. Новый срок снимает отметку.
  check_since timestamptz,
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  check (planned_start_at is not null or actual_start_at is not null),
  check (planned_end_at is null or planned_end_at > coalesce(actual_start_at, planned_start_at)),
  check (state in ('draft', 'cancelled') or confirmed_at is not null),
  check (state <> 'finished' or actual_end_at is not null),
  check ((state = 'cancelled') = (cancel_reason is not null)),
  foreign key (org_id, service_id) references core.services (org_id, id),
  foreign key (org_id, registered_by) references core.people (org_id, id)
);
create index outages_org_registered on core.outages (org_id, registered_at desc, id desc);
create index outages_open on core.outages (org_id, resource) where state in ('draft', 'confirmed');
-- По одному черновику учётной системы — одна неотменённая запись.
create unique index outages_notice_once on core.outages (notice_id) where notice_id is not null and state <> 'cancelled';

-- Место отключения: весь дом, подъезд или стояк. Восстановление отмечается у каждого места отдельно.
-- Подъезд с restored_at внутри целиком отключённого дома — исключение: там ресурс уже есть.
create table core.outage_places (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  outage_id uuid not null,
  house_id uuid not null references core.houses (id),
  part text not null check (part in ('house', 'entrance', 'riser')),
  name text check (length(name) between 1 and 60),
  confirmed_at timestamptz,
  restored_at timestamptz,
  restored_by uuid,
  created_at timestamptz not null default now(),
  check ((part = 'house') = (name is null)),
  check ((restored_at is null) = (restored_by is null)),
  foreign key (org_id, outage_id) references core.outages (org_id, id)
);
create unique index outage_places_once on core.outage_places (outage_id, house_id, part, coalesce(lower(name), ''));
create index outage_places_house on core.outage_places (house_id);

-- История отключения: только дозапись. Прежние сроки и причины остаются здесь.
create table core.outage_history (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  outage_id uuid not null,
  at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  action text not null check (action in ('registered', 'updated', 'places_added', 'confirmed', 'terms', 'restored',
    'finished', 'cancelled', 'overdue', 'tasks_linked')),
  note text check (length(note) <= 500),
  places jsonb not null default '[]',
  changes jsonb not null default '[]',
  foreign key (org_id, outage_id) references core.outages (org_id, id)
);
create index outage_history_outage on core.outage_history (outage_id, id);

do $$
declare t text;
begin
  foreach t in array array['outages', 'outage_places', 'outage_history'] loop
    execute format('alter table core.%I enable row level security', t);
    execute format('alter table core.%I force row level security', t);
    execute format('create policy %I on core.%I using (org_id = nullif(current_setting(''app.org_id'', true), '''')::uuid)
      with check (org_id = nullif(current_setting(''app.org_id'', true), '''')::uuid)', t || '_own_org', t);
  end loop;
end $$;

-- Обращение во время отключения: check — ждёт проверки диспетчером, linked — связь подтверждена.
alter table core.tasks add column outage_id uuid;
alter table core.tasks add column outage_link text check (outage_link in ('check', 'linked'));
alter table core.tasks add constraint tasks_outage_pair check ((outage_id is null) = (outage_link is null));
alter table core.tasks add constraint tasks_outage_fk foreign key (org_id, outage_id) references core.outages (org_id, id);
create index tasks_outage on core.tasks (outage_id, outage_link) where outage_id is not null;

-- Новый итог закрытия: обращение по известному отключению. Прежние значения остаются.
alter table core.tasks drop constraint tasks_resolution_kind_check;
alter table core.tasks add constraint tasks_resolution_kind_check
  check (resolution_kind in ('consultation', 'solved_by_phone', 'contacts_given', 'passed_to_partner', 'outage'));
