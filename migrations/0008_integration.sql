-- Приём данных от агента подключений: учётка агента, копия справочников внешней системы, словари ядра.
-- Копия только для чтения людьми; пишет в неё только приём от агента.
create table auth.agent_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  name text not null check (length(name) between 1 and 100),
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table auth.agent_keys enable row level security;
create policy agent_keys_own_org on auth.agent_keys
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

create function auth.agent_for_token(p_hash bytea)
returns table (agent_id uuid, org_id uuid, name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select k.id, k.org_id, k.name from auth.agent_keys k where k.token_hash = p_hash and k.revoked_at is null
$$;
revoke all on function auth.agent_for_token(bytea) from public;

create schema if not exists integration;

create table integration.units (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  connector text not null,
  external_id text not null,
  name text not null,
  active boolean not null,
  full_mark text,
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (org_id, connector, external_id)
);

create table integration.houses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  connector text not null,
  external_id text not null,
  unit_external_id text,
  address jsonb not null,
  fias_id uuid,
  floors integer,
  entrances integer,
  built_year integer,
  active boolean not null,
  full_mark text,
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (org_id, connector, external_id)
);

create table integration.accounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  connector text not null,
  external_id text not null,
  number text not null,
  house_external_id text not null,
  premise text,
  entrance text,
  floor text,
  opened_on date,
  closed_on date,
  active boolean not null,
  full_mark text,
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (org_id, connector, external_id)
);
create index accounts_house on integration.accounts (org_id, connector, house_external_id);

create table integration.debt_snapshots (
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
create unique index debt_snapshots_one_current on integration.debt_snapshots (org_id, connector, period)
  where status = 'current';

create table integration.debts (
  snapshot_id uuid not null references integration.debt_snapshots (id),
  org_id uuid not null,
  account_external_id text not null,
  amount numeric(14, 2) not null,
  overdue_months integer,
  primary key (snapshot_id, account_external_id)
);

create table integration.calls (
  org_id uuid not null references core.organizations (id),
  connector text not null,
  external_id text not null,
  received_at timestamptz not null,
  topic_code text not null,
  state text not null,
  external_state_code text,
  routed_to text,
  external_due_at timestamptz,
  task_id uuid not null references core.tasks (id),
  read_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, connector, external_id)
);

create table integration.stream_state (
  org_id uuid not null references core.organizations (id),
  connector text not null,
  stream text not null check (stream in ('units', 'houses', 'accounts', 'debts', 'calls')),
  cursor text,
  last_read_at timestamptz,
  last_full_at timestamptz,
  primary key (org_id, connector, stream)
);

create table integration.connectors (
  org_id uuid not null references core.organizations (id),
  connector text not null,
  agent_version text,
  query_version text,
  source_reachable boolean,
  queue_length integer,
  last_error jsonb,
  last_heartbeat_at timestamptz,
  primary key (org_id, connector)
);

create table integration.topic_codes (
  org_id uuid not null,
  connector text not null,
  topic_code text not null,
  work_type_id uuid not null,
  primary key (org_id, connector, topic_code),
  foreign key (org_id, work_type_id) references core.work_types (org_id, id)
);

create table integration.route_codes (
  org_id uuid not null,
  connector text not null,
  routed_to text not null,
  service_id uuid not null,
  primary key (org_id, connector, routed_to),
  foreign key (org_id, service_id) references core.services (org_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['units', 'houses', 'accounts', 'debt_snapshots', 'debts', 'calls',
                           'stream_state', 'connectors', 'topic_codes', 'route_codes'] loop
    execute format('alter table integration.%I enable row level security', t);
    execute format('alter table integration.%I force row level security', t);
    execute format($p$create policy %I on integration.%I
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$, t || '_own_org', t);
  end loop;
end $$;
