-- Распределение задач из обращений и расшифровка ручной темы оператора (решения владельца 18.12.2026).
-- Только добавления: новые столбцы со значением по умолчанию и новая таблица.

-- Участок (служба) дома: задачи по дому идут ему, если внешняя система явно не передала их службе с приоритетом.
alter table core.houses add column service_id uuid;
alter table core.houses add constraint houses_service_fk
  foreign key (org_id, service_id) references core.services (org_id, id);

-- Передача внешней системы важнее участка дома (Аварийная, Электрослужба).
alter table integration.route_codes add column priority boolean not null default false;

-- «Тихая» задача из прошлого: только учёт — без доставки, подъёма к начальству и «возможной аварии».
alter table core.tasks add column quiet boolean not null default false;

-- Правила расшифровки ручной темы оператора: по порядку, первое подходящее.
create table integration.topic_hints (
  org_id uuid not null references core.organizations (id),
  position integer not null check (position >= 0),
  pattern text not null check (length(pattern) between 1 and 300),
  label text not null check (length(label) between 1 and 80),
  work_type_id uuid,
  primary key (org_id, position),
  foreign key (org_id, work_type_id) references core.work_types (org_id, id)
);
alter table integration.topic_hints enable row level security;
alter table integration.topic_hints force row level security;
create policy topic_hints_own_org on integration.topic_hints
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
