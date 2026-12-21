-- Показания приборов от жителей из бота (только по подтверждённой привязке счёта) и файлы показаний
-- для штатной загрузки в учётную систему сотрудником. Сами в учётную систему не пишем. Только добавление.

create table integration.readings_exports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  file_name text not null check (file_name ~ '^X_\d{8}_\d{1,4}\.xml$'),
  body text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  rows integer not null check (rows > 0),
  status text not null check (status in ('built', 'checked', 'discarded')),
  note text check (length(note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  decided_at timestamptz,
  decided_by uuid
);
-- Пока прошлый файл не проверен или не отброшен, новый не собираем.
create unique index readings_exports_pending on integration.readings_exports (org_id) where status = 'built';
create index readings_exports_created on integration.readings_exports (org_id, created_at desc);

create table channel.meter_submissions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  resident_id uuid not null references channel.residents (id),
  link_id uuid not null references channel.account_links (id),
  connector text not null,
  meter_external_id text not null,
  account_external_id text not null,
  value numeric(18, 3) not null check (value >= 0),
  previous_value numeric(18, 4),
  previous_read_on date,
  status text not null check (status in ('review', 'accepted', 'rejected', 'exported', 'replaced')),
  problem text check (problem in ('no_previous', 'jump', 'less_than_previous', 'too_long', 'verification_overdue',
                                  'inactive', 'multi_tariff', 'by_staff')),
  export_id uuid references integration.readings_exports (id),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid,
  check (status <> 'exported' or export_id is not null)
);
-- По прибору одно действующее показание до выгрузки: новое заменяет прежнее.
create unique index meter_submissions_open on channel.meter_submissions (org_id, connector, meter_external_id)
  where status in ('review', 'accepted');
create index meter_submissions_status on channel.meter_submissions (org_id, status, created_at desc);
create index meter_submissions_resident on channel.meter_submissions (org_id, resident_id, created_at desc);
create index meter_submissions_export on channel.meter_submissions (export_id) where export_id is not null;

do $$
declare t text;
begin
  foreach t in array array['integration.readings_exports', 'channel.meter_submissions'] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format($p$create policy %I on %s
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$,
      replace(t, '.', '_') || '_own_org', t);
  end loop;
end $$;
