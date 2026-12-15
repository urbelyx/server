-- Свой реестр домов Urbelyx (решение владельца 15.12.2026).
-- Дом — запись ядра со своим номером. Внешние системы (учётная система, позже другие)
-- связаны с ним через core.house_links: один внешний номер — один дом Urbelyx,
-- у одного дома может быть несколько внешних номеров из разных систем.
-- Копия учётной системы (integration.houses) остаётся как есть и по-прежнему главный источник данных дома.
-- Существующие номера домов сохраняются: дом получает тот же UUID, что запись копии,
-- поэтому ссылки задач, оповещений и бота не меняются.

create table core.houses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  address jsonb not null,
  address_norm text,
  address_tokens text[],
  fias_id uuid,
  floors integer,
  entrances integer,
  built_year integer,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id)
);
create index houses_org_norm on core.houses (org_id, address_norm);
create index houses_tokens on core.houses using gin (address_tokens);

create table core.house_links (
  org_id uuid not null,
  connector text not null check (length(connector) between 1 and 64),
  external_id text not null check (length(external_id) between 1 and 200),
  house_id uuid not null,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (org_id, connector, external_id),
  foreign key (org_id, house_id) references core.houses (org_id, id)
);
create index house_links_house on core.house_links (house_id);
-- Данные дома обновляет только одна связь — главная.
create unique index house_links_one_primary on core.house_links (house_id) where is_primary;

alter table core.houses enable row level security;
alter table core.houses force row level security;
create policy houses_own_org on core.houses
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table core.house_links enable row level security;
alter table core.house_links force row level security;
create policy house_links_own_org on core.house_links
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Перенос: каждый дом копии становится домом Urbelyx с тем же UUID и главной связью.
insert into core.houses (id, org_id, address, address_norm, address_tokens, fias_id, floors, entrances, built_year, active)
select id, org_id, address, address_norm, address_tokens, fias_id, floors, entrances, built_year, active
from integration.houses;

insert into core.house_links (org_id, connector, external_id, house_id, is_primary)
select org_id, connector, external_id, id, true from integration.houses;

-- Дом задачи — отдельное поле со связью в базе. Берётся из адреса задачи (address.houseId),
-- поэтому договор и все места, которые пишут адрес, не меняются.
alter table core.tasks add column house_id uuid generated always as ((address->>'houseId')::uuid) stored;

-- Проверка перед связью: ни одна задача и ни одно оповещение не ссылаются на несуществующий дом.
-- Если такие есть, миграция останавливается целиком и ничего не меняет.
do $$
declare lost_tasks integer; lost_notices integer;
begin
  select count(*) into lost_tasks from core.tasks t
    where t.house_id is not null and not exists (select 1 from core.houses h where h.id = t.house_id and h.org_id = t.org_id);
  select count(*) into lost_notices from core.house_notices n
    where n.house_id is not null and not exists (select 1 from core.houses h where h.id = n.house_id and h.org_id = n.org_id);
  if lost_tasks > 0 or lost_notices > 0 then
    raise exception 'Реестр домов: задач без дома %, оповещений без дома % — перенос остановлен', lost_tasks, lost_notices;
  end if;
end $$;

alter table core.tasks add constraint tasks_house_fk
  foreign key (org_id, house_id) references core.houses (org_id, id);
create index tasks_house_id_received on core.tasks (house_id, received_at) where house_id is not null;

alter table core.house_notices add constraint house_notices_house_fk
  foreign key (org_id, house_id) references core.houses (org_id, id);
