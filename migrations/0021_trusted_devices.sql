-- Второй шаг без сторонних приложений: доверенный телефон (подтверждает начальник) и подтверждение входа в панель
-- на нём. Только добавления.
create table auth.devices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  key_hash bytea not null,
  name text not null default '',
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid,
  revoked_at timestamptz,
  totp_secret text,
  secret_delivered_at timestamptz,
  totp_last_step bigint,
  last_seen_at timestamptz,
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create unique index devices_one_live on auth.devices (person_id, key_hash) where revoked_at is null;
create index devices_pending on auth.devices (org_id, created_at) where approved_at is null and revoked_at is null;
alter table auth.devices enable row level security;
alter table auth.devices force row level security;
create policy devices_own_org on auth.devices
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table auth.sessions add column device_id uuid references auth.devices (id);
-- Вход в панель прошёл второй шаг (подтверждение в приложении или код).
alter table auth.sessions add column verified boolean not null default false;

create table auth.login_challenges (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  challenge_hash bytea not null unique,
  number text not null,
  choices text[] not null,
  where_text text not null,
  ip inet,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  state text not null default 'pending' check (state in ('pending', 'approved', 'denied', 'used')),
  decided_at timestamptz,
  decided_device uuid,
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index login_challenges_person on auth.login_challenges (person_id, created_at desc);
alter table auth.login_challenges enable row level security;
alter table auth.login_challenges force row level security;
create policy login_challenges_own_org on auth.login_challenges
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Панель ждёт подтверждения без входа: организацию узнаём по ключу ожидания.
create function auth.challenge_for(p_hash bytea)
returns table (id uuid, org_id uuid, person_id uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select c.id, c.org_id, c.person_id from auth.login_challenges c where c.challenge_hash = p_hash
$$;
revoke all on function auth.challenge_for(bytea) from public;
