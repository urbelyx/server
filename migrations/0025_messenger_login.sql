-- Вход сотрудника через MAX и привязка MAX к сотруднику (как в старом приложении), галочки функций организации.
-- Только добавления. Все галочки по умолчанию выключены.
alter table core.org_settings add column messenger_login boolean not null default false;
alter table core.org_settings add column ai_suggestions boolean not null default false;
alter table core.org_settings add column resident_replies boolean not null default false;

-- MAX сотрудника: по нему бот узнаёт, кто нажал «Начать». Один MAX — один сотрудник в организации.
create table core.staff_messengers (
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  channel text not null check (channel in ('max')),
  sender_id text not null,
  linked_at timestamptz not null default now(),
  primary key (org_id, person_id, channel),
  unique (org_id, channel, sender_id),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
alter table core.staff_messengers enable row level security;
alter table core.staff_messengers force row level security;
create policy staff_messengers_own_org on core.staff_messengers
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Ссылка «привязать MAX»: 10 минут, один раз. Хранится только отпечаток.
create table core.messenger_link_codes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  channel text not null check (channel in ('max')),
  code_hash bytea not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  foreign key (org_id, person_id) references core.people (org_id, id)
);
alter table core.messenger_link_codes enable row level security;
alter table core.messenger_link_codes force row level security;
create policy messenger_link_codes_own_org on core.messenger_link_codes
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Вход через MAX: приложение начинает (организация ещё неизвестна), бот подтверждает, приложение забирает вход.
-- Строки видны программе только через функции ниже. Ключ приложения и код ссылки — только отпечатки.
create table auth.messenger_logins (
  id uuid primary key default gen_random_uuid(),
  request_hash bytea not null unique,
  code_hash bytea not null unique,
  channel text not null check (channel in ('max')),
  device_id text,
  device_name text,
  org_id uuid references core.organizations (id),
  person_id uuid,
  state text not null default 'pending' check (state in ('pending', 'approved', 'denied', 'used')),
  reason text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index messenger_logins_created on auth.messenger_logins (created_at);
alter table auth.messenger_logins enable row level security;
alter table auth.messenger_logins force row level security;
create policy messenger_logins_none on auth.messenger_logins using (false) with check (false);

create function auth.start_messenger_login(p_request bytea, p_code bytea, p_channel text, p_device_id text, p_device_name text, p_until timestamptz)
returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp as $$
  insert into auth.messenger_logins (request_hash, code_hash, channel, device_id, device_name, expires_at)
  values (p_request, p_code, p_channel, p_device_id, p_device_name, p_until)
$$;
revoke all on function auth.start_messenger_login(bytea, bytea, text, text, text, timestamptz) from public;

-- Бот: решение по коду из ссылки. Только ожидающий и не устаревший вход; отдаёт имя устройства для ответа.
create function auth.decide_messenger_login(p_code bytea, p_channel text, p_org uuid, p_person uuid, p_state text, p_reason text)
returns table (device_name text)
language sql volatile security definer set search_path = pg_catalog, pg_temp as $$
  update auth.messenger_logins set state = p_state, reason = p_reason, org_id = p_org, person_id = p_person
  where code_hash = p_code and channel = p_channel and state = 'pending' and expires_at > now()
    and p_state in ('approved', 'denied')
  returning coalesce(device_name, '')
$$;
revoke all on function auth.decide_messenger_login(bytea, text, uuid, uuid, text, text) from public;

-- Приложение: состояние входа. Подтверждённый отдаётся один раз (становится used) и только активному сотруднику.
create function auth.poll_messenger_login(p_request bytea)
returns table (state text, reason text, org_id uuid, person_id uuid, device_id text, device_name text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare r auth.messenger_logins;
begin
  select * into r from auth.messenger_logins m where m.request_hash = p_request for update;
  if not found or (r.state = 'pending' and r.expires_at <= now()) or r.state = 'used' then
    return query select 'expired'::text, null::text, null::uuid, null::uuid, null::text, null::text;
    return;
  end if;
  if r.state = 'approved' then
    update auth.messenger_logins m set state = 'used' where m.id = r.id;
    if not exists (select 1 from core.people p where p.id = r.person_id and p.org_id = r.org_id and p.active) then
      return query select 'denied'::text, 'messenger_not_linked'::text, null::uuid, null::uuid, null::text, null::text;
      return;
    end if;
  end if;
  return query select r.state, r.reason, r.org_id, r.person_id, r.device_id, r.device_name;
end
$$;
revoke all on function auth.poll_messenger_login(bytea) from public;
