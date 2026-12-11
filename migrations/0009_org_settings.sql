-- Настройки организации. Строки нет — действуют значения по умолчанию.
create table core.org_settings (
  org_id uuid primary key references core.organizations (id),
  honor_dispatcher_closed boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table core.org_settings enable row level security;
alter table core.org_settings force row level security;
create policy org_settings_own_org on core.org_settings
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
