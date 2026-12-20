-- Защита перед доступом снаружи: адрес и время последнего запроса у входа, журнал попыток входа.
-- Адреса хранятся 30 дней (чистит фоновая проверка). Только добавления.
alter table auth.sessions add column created_ip inet;
alter table auth.sessions add column last_ip inet;
alter table auth.sessions add column last_seen_at timestamptz;

create table auth.login_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  at timestamptz not null default now(),
  result text not null check (result in ('success', 'wrong_password', 'locked')),
  client text check (client in ('web', 'android')),
  ip inet,
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index login_events_person_at on auth.login_events (person_id, at desc);
create index login_events_at on auth.login_events (at);
alter table auth.login_events enable row level security;
alter table auth.login_events force row level security;
create policy login_events_own_org on auth.login_events
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
