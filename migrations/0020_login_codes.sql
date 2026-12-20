-- Вход работника в приложение по коду от мастера: 8 цифр, 10 минут, один раз. Хранится только отпечаток кода.
-- Только добавления.
create table auth.login_codes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  code_hash bytea not null unique,
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index login_codes_person on auth.login_codes (person_id, created_at desc);
alter table auth.login_codes enable row level security;
alter table auth.login_codes force row level security;
create policy login_codes_own_org on auth.login_codes
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- До входа организация неизвестна: погасить код можно только через эту функцию (один раз, атомарно).
-- Отдаёт организацию и сотрудника, только если код действует и сотрудник активен.
create function auth.take_login_code(p_hash bytea)
returns table (org_id uuid, person_id uuid)
language sql volatile security definer set search_path = pg_catalog, pg_temp as $$
  update auth.login_codes c set used_at = now()
  from core.people p
  where c.code_hash = p_hash and c.used_at is null and c.revoked_at is null and c.expires_at > now()
    and p.id = c.person_id and p.active
  returning c.org_id, c.person_id
$$;
revoke all on function auth.take_login_code(bytea) from public;
