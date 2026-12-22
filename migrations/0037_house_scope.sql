-- Свои дома организации (владелец, 22.12.2026). В учётной системе ИРКЦ дом заведён объектом под каждую
-- организацию, за которую ИРКЦ начисляет плату («Район 1» … «Район 11»). Свои дома — только в своих разделах
-- («Район 1», «Район 4»); бот предлагает жителю только их. Нет строки — свои все дома (как раньше).
create table core.house_scope (
  org_id uuid primary key references core.organizations (id),
  -- Начало адреса объекта до первой запятой: «Район 1» подходит к «Район 1», но не к «Район 10».
  own_sections text[] not null check (cardinality(own_sections) between 1 and 20),
  updated_at timestamptz not null default now()
);

alter table core.house_scope enable row level security;
alter table core.house_scope force row level security;
create policy house_scope_own_org on core.house_scope
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
