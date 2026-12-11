-- Вход по логину и паролю. Пароль хранится только как стойкий отпечаток (scrypt), ключ входа — как SHA-256.
-- Правило строк включено без FORCE: владелец таблиц (учётка миграций) читает их в двух функциях ниже,
-- а программа ходит в базу своей учёткой (не владелец) и видит только строки своей организации.
create schema if not exists auth;

create table auth.credentials (
  person_id uuid primary key,
  org_id uuid not null,
  login text not null unique check (login ~ '^[a-z0-9._-]{3,100}$'),
  password_hash text not null,
  must_change boolean not null default true,
  failed_count integer not null default 0,
  locked_until timestamptz,
  changed_at timestamptz not null default now(),
  foreign key (org_id, person_id) references core.people (org_id, id)
);

create table auth.sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  org_id uuid not null,
  person_id uuid not null,
  client text not null check (client in ('web', 'android')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index sessions_person on auth.sessions (person_id) where revoked_at is null;

alter table auth.credentials enable row level security;
create policy credentials_own_org on auth.credentials
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table auth.sessions enable row level security;
create policy sessions_own_org on auth.sessions
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- До входа организация ещё неизвестна: найти её можно только по логину или по ключу.
create function auth.credential_for_login(p_login text)
returns table (person_id uuid, org_id uuid, password_hash text, must_change boolean,
               failed_count integer, locked_until timestamptz, active boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select c.person_id, c.org_id, c.password_hash, c.must_change, c.failed_count, c.locked_until, p.active
  from auth.credentials c join core.people p on p.id = c.person_id
  where c.login = p_login
$$;

create function auth.session_for_token(p_hash bytea)
returns table (session_id uuid, org_id uuid, person_id uuid, must_change boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select s.id, s.org_id, s.person_id, coalesce(c.must_change, false)
  from auth.sessions s left join auth.credentials c on c.person_id = s.person_id
  where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now()
$$;

-- Выполнять функции может только учётка программы: права выдаются при развёртывании (infra).
revoke all on function auth.credential_for_login(text) from public;
revoke all on function auth.session_for_token(bytea) from public;
