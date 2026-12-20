-- Учёт по приборам (решение владельца 20.12.2026): приборы из облачной системы учёта, привязка к дому реестра,
-- суточные записи с исходными значениями, решения инженера, события «прибор молчит».
-- Только добавления: новая схема и таблицы; два правила (check) расширены новыми значениями, данные не меняются.

create schema metering;

-- Прибор во внешней системе. Пишет только приём от подключения.
create table metering.meters (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  connector text not null check (length(connector) between 1 and 32),
  external_id text not null check (length(external_id) between 1 and 64),
  label text not null check (length(label) between 1 and 200),
  resource text not null check (resource in ('heat', 'water', 'other')),
  model_code text check (length(model_code) <= 64),
  serial text check (length(serial) <= 64),
  address_text text check (length(address_text) <= 300),
  active boolean not null default true,
  -- Метка последнего полного списка, в котором был прибор: кого нет в полном списке — неактивен.
  full_mark text,
  -- Какие сутки подключение уже перечитывало: пропуск считается только внутри этого окна.
  checked_from date,
  checked_to date,
  read_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, connector, external_id),
  unique (org_id, id)
);

-- Привязка прибора к дому и вводу с датами. Ставит человек; история не удаляется.
create table metering.meter_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  meter_id uuid not null,
  house_id uuid not null,
  input text not null check (input in ('heating', 'hot_water', 'combined')),
  valid_from date not null,
  valid_to date,
  confirmed_by uuid,
  close_reason text check (length(close_reason) <= 500),
  created_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from),
  foreign key (org_id, meter_id) references metering.meters (org_id, id),
  foreign key (org_id, house_id) references core.houses (org_id, id)
);
create unique index meter_links_one_open on metering.meter_links (meter_id) where valid_to is null;
create index meter_links_house on metering.meter_links (house_id);

-- Сутки одной системы (ввода) прибора: исходные значения как пришли и общие поля.
create table metering.days (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  meter_id uuid not null,
  day date not null,
  system smallint not null check (system between 1 and 9),
  complete boolean not null,
  common jsonb not null,
  raw jsonb not null,
  revisions integer not null default 0,
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, meter_id, day, system),
  unique (org_id, id),
  foreign key (org_id, meter_id) references metering.meters (org_id, id)
);

-- Прежние значения суток, когда облако прислало другие (поздний архив, исправление). Только дозапись.
create table metering.day_revisions (
  org_id uuid not null,
  day_id uuid not null,
  complete boolean not null,
  common jsonb not null,
  raw jsonb not null,
  replaced_at timestamptz not null default now(),
  foreign key (org_id, day_id) references metering.days (org_id, id)
);
create index day_revisions_day on metering.day_revisions (day_id, replaced_at);

-- Решения инженера по суткам. Только дозапись; действует последнее. Исходные значения не меняются.
create table metering.day_decisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  day_id uuid not null,
  action text not null check (action in ('exclude', 'include', 'correct')),
  reason text not null check (length(reason) between 1 and 500),
  common jsonb,
  decided_by uuid not null,
  decided_at timestamptz not null default now(),
  foreign key (org_id, day_id) references metering.days (org_id, id)
);
create index day_decisions_day on metering.day_decisions (day_id, decided_at desc);

-- Событие «прибор молчит»: single — один прибор (одна задача), mass — общий сбой подключения (без задач).
create table metering.outages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  connector text not null,
  kind text not null check (kind in ('single', 'mass')),
  meter_id uuid,
  meters integer not null default 1,
  started_day date not null,
  ended_day date,
  missing_days integer not null default 0,
  task_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'single') = (meter_id is not null)),
  foreign key (org_id, meter_id) references metering.meters (org_id, id)
);
create unique index outages_one_open_single on metering.outages (meter_id) where ended_day is null;
create unique index outages_one_open_mass on metering.outages (org_id, connector) where ended_day is null and kind = 'mass';

-- Настройки организации. Нет строки — значения по умолчанию: 3 суток, доля 0,3, задачи «только учёт».
create table metering.settings (
  org_id uuid primary key references core.organizations (id),
  outage_days integer not null default 3 check (outage_days between 1 and 30),
  mass_share numeric(4, 3) not null default 0.3 check (mass_share between 0.05 and 1),
  task_mode text not null default 'quiet' check (task_mode in ('off', 'quiet', 'normal')),
  work_type_id uuid,
  updated_at timestamptz not null default now(),
  foreign key (org_id, work_type_id) references core.work_types (org_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['meters', 'meter_links', 'days', 'day_revisions', 'day_decisions', 'outages', 'settings'] loop
    execute format('alter table metering.%I enable row level security', t);
    execute format('alter table metering.%I force row level security', t);
    execute format($p$create policy %I on metering.%I
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$, t || '_own_org', t);
  end loop;
end $$;

-- Новые значения: задача из сбоя прибора, потоки состояния подключения учёта.
alter table core.tasks drop constraint tasks_source_kind_check;
alter table core.tasks add constraint tasks_source_kind_check
  check (source_kind in ('manual', 'call', 'messenger', 'meter'));
alter table integration.stream_state drop constraint stream_state_stream_check;
alter table integration.stream_state add constraint stream_state_stream_check
  check (stream in ('units', 'houses', 'accounts', 'debts', 'calls', 'meters', 'meter_days'));
