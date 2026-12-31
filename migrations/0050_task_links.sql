-- Одно обращение, несколько связанных заявок (решение владельца 25.12.2026): вторую неисправность диспетчер отделяет в свою заявку.
-- Новая таблица, строки core.tasks не меняются. Прежняя версия ядра о ней не знает: обе заявки для неё — обычные.
create table core.task_links (
  -- Отделённая заявка: обращение у неё одно.
  task_id uuid primary key references core.tasks (id),
  org_id uuid not null references core.organizations (id),
  -- Заявка, с которой началось обращение. Сама она отделённой не бывает: делят отделённую — связь всё равно с первой.
  first_id uuid not null references core.tasks (id),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  check (task_id <> first_id),
  foreign key (org_id, created_by) references core.people (org_id, id)
);
create index task_links_first on core.task_links (first_id);

alter table core.task_links enable row level security;
alter table core.task_links force row level security;
create policy task_links_own_org on core.task_links
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
