-- Копия расчётов учётной системы по лицевым счетам (оплаты, квитанции, приборы, показания, контакты),
-- привязки жителей из бота к счетам и напоминания о поверке. Три галочки организации, все выключены.
-- Только добавления: новые таблицы и столбцы; проверка потоков в stream_state расширяется (старые значения остаются).

alter table core.org_settings add column resident_accounts boolean not null default false;
alter table core.org_settings add column meter_reminders boolean not null default false;
alter table core.org_settings add column readings_export boolean not null default false;

alter table integration.stream_state drop constraint stream_state_stream_check;
alter table integration.stream_state add constraint stream_state_stream_check check (stream in
  ('units', 'houses', 'accounts', 'debts', 'calls', 'payments', 'receipts', 'meters', 'readings', 'contacts'));

-- Поиск лицевого счёта по номеру в карточке жителя.
create index accounts_number on integration.accounts (org_id, number);

create table integration.payments (
  org_id uuid not null references core.organizations (id),
  connector text not null,
  external_id text not null,
  account_external_id text not null,
  paid_on date not null,
  amount numeric(14, 2) not null,
  period text check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  channel text check (length(channel) <= 100),
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, connector, external_id)
);
create index payments_account on integration.payments (org_id, connector, account_external_id, paid_on desc);

create table integration.receipt_snapshots (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  connector text not null,
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  mark text not null,
  complete boolean not null,
  status text not null check (status in ('loading', 'current', 'replaced')),
  read_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (org_id, connector, period, mark)
);
create unique index receipt_snapshots_one_current on integration.receipt_snapshots (org_id, connector, period)
  where status = 'current';

create table integration.receipts (
  snapshot_id uuid not null references integration.receipt_snapshots (id),
  org_id uuid not null,
  account_external_id text not null,
  opening_balance numeric(14, 2),
  charged numeric(14, 2),
  paid numeric(14, 2),
  to_pay numeric(14, 2) not null,
  closing_balance numeric(14, 2),
  primary key (snapshot_id, account_external_id)
);
-- Частые суммы «к оплате» не годятся для проверки личности: считаем, у скольких счетов такая же.
create index receipts_to_pay on integration.receipts (snapshot_id, to_pay);

create table integration.meters (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  connector text not null,
  external_id text not null,
  account_external_id text not null,
  service text not null check (length(service) between 1 and 100),
  serial_number text check (length(serial_number) <= 50),
  digits integer check (digits between 1 and 12),
  installed_on date,
  verified_on date,
  next_verification_on date,
  tariffs integer check (tariffs between 1 and 3),
  active boolean not null,
  full_mark text,
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (org_id, connector, external_id)
);
create index meters_account on integration.meters (org_id, connector, account_external_id) where active;
create index meters_next_verification on integration.meters (org_id, next_verification_on) where active;

create table integration.readings (
  org_id uuid not null references core.organizations (id),
  connector text not null,
  external_id text not null,
  meter_external_id text not null,
  account_external_id text not null,
  read_on date not null,
  period text check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  value numeric(18, 4) not null,
  consumption numeric(18, 4),
  input_type text check (length(input_type) <= 16),
  tariff integer check (tariff between 0 and 2),
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, connector, external_id)
);
create index readings_meter on integration.readings (org_id, connector, meter_external_id, read_on desc);

-- Личные данные: плательщик и телефоны. В журнал и логи не попадают.
-- phone_keys — последние 10 цифр каждого номера, для сверки с номером жителя из мессенджера.
create table integration.contacts (
  org_id uuid not null references core.organizations (id),
  connector text not null,
  account_external_id text not null,
  payer_name text check (length(payer_name) <= 100),
  phones jsonb not null default '[]'::jsonb,
  phone_keys text[] not null default '{}',
  -- Плательщик умер по учётной системе: бот не обращается по имени, привязку подтверждает только сотрудник.
  payer_deceased boolean not null default false,
  active boolean not null,
  full_mark text,
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, connector, account_external_id)
);

-- Привязка жителя из бота к лицевому счёту. Одна действующая (ждёт или подтверждена) на жителя и счёт.
create table channel.account_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  resident_id uuid not null references channel.residents (id),
  channel text not null,
  chat_id text not null check (length(chat_id) between 1 and 64),
  connector text not null,
  account_external_id text not null,
  status text not null check (status in ('pending', 'confirmed', 'rejected', 'revoked')),
  method text check (method in ('phone', 'staff')),
  reason text check (reason in ('no_phone', 'phone_mismatch', 'payer_changed', 'phone_removed', 'by_resident', 'by_staff')),
  -- Номер жителя (последние 10 цифр), с которым прошла проверка, и отпечаток плательщика: если в учётной системе
  -- они изменятся, привязка снимается.
  phone_key text not null check (phone_key ~ '^\d{10}$'),
  payer_key text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid,
  check (status <> 'confirmed' or method is not null)
);
create unique index account_links_active on channel.account_links (org_id, resident_id, connector, account_external_id)
  where status in ('pending', 'confirmed');
create index account_links_status on channel.account_links (org_id, status, created_at desc);
create index account_links_account on channel.account_links (org_id, connector, account_external_id)
  where status in ('pending', 'confirmed');

-- Попытки проверки: после 3 неудач за сутки у жителя или 5 по одному счёту — пауза.
create table channel.account_checks (
  id bigint generated always as identity primary key,
  org_id uuid not null references core.organizations (id),
  resident_id uuid not null references channel.residents (id),
  account_number text check (length(account_number) <= 32),
  ok boolean not null,
  at timestamptz not null default now()
);
create index account_checks_resident on channel.account_checks (org_id, resident_id, at desc);
create index account_checks_number on channel.account_checks (org_id, account_number, at desc);

-- Напоминания о поверке: одно на жителя, прибор и срок.
create table channel.meter_reminders (
  org_id uuid not null references core.organizations (id),
  resident_id uuid not null references channel.residents (id),
  connector text not null,
  meter_external_id text not null,
  due_on date not null,
  sent_at timestamptz not null default now(),
  primary key (org_id, resident_id, connector, meter_external_id, due_on)
);

do $$
declare t text;
begin
  foreach t in array array['integration.payments', 'integration.receipt_snapshots', 'integration.receipts', 'integration.meters',
                           'integration.readings', 'integration.contacts', 'channel.account_links', 'channel.account_checks',
                           'channel.meter_reminders'] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format($p$create policy %I on %s
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$,
      replace(t, '.', '_') || '_own_org', t);
  end loop;
end $$;
