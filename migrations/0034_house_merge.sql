-- Склейка домов: один физический дом, заведённый в учётной системе несколькими объектами
-- (по одному на «район»), становится одним домом Urbelyx со всеми связями (сверка 22.12.2026).
-- Склеенный дом не удаляется: он остаётся строкой с пометкой merged_into и active = false.
-- Каждая склейка записана в core.house_merges со всем, что нужно для отката.

alter table core.houses add column merged_into uuid;
alter table core.houses add constraint houses_merged_into_fk
  foreign key (org_id, merged_into) references core.houses (org_id, id);
alter table core.houses add constraint houses_merged_not_self check (merged_into is distinct from id);
create index houses_merged_into on core.houses (merged_into) where merged_into is not null;

create table core.house_merges (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  batch_id uuid not null,
  into_house uuid not null,
  from_house uuid not null,
  -- связи, перенесённые на главный дом: [{"connector", "externalId", "wasPrimary"}]
  links jsonb not null,
  task_ids uuid[] not null default '{}',
  notice_ids uuid[] not null default '{}',
  from_active boolean not null,
  from_service_id uuid,
  into_service_before uuid,
  into_active_before boolean not null,
  reason text not null check (length(reason) between 1 and 200),
  -- clock_timestamp: порядок склеек внутри одной транзакции нужен для отката в обратном порядке
  created_at timestamptz not null default clock_timestamp(),
  undone_at timestamptz,
  foreign key (org_id, into_house) references core.houses (org_id, id),
  foreign key (org_id, from_house) references core.houses (org_id, id)
);
create index house_merges_batch on core.house_merges (org_id, batch_id);
-- Дом склеивается не больше одного раза одновременно.
create unique index house_merges_from_once on core.house_merges (from_house) where undone_at is null;

alter table core.house_merges enable row level security;
alter table core.house_merges force row level security;
create policy house_merges_own_org on core.house_merges
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
