-- Оповещения жителям по дому (плановые работы, отключения). Пока только черновики для диспетчера.
create table core.house_notices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  house_id uuid,
  address_text text not null check (length(address_text) between 1 and 300),
  title text not null check (length(title) between 1 and 500),
  text text check (length(text) <= 2000),
  status text not null default 'draft' check (status in ('draft')),
  source_kind text not null check (source_kind in ('manual', 'call', 'messenger')),
  source_external_id text,
  received_at timestamptz not null,
  until_at timestamptz,
  external_state text check (length(external_state) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index house_notices_source_once on core.house_notices (org_id, source_kind, source_external_id)
  where source_external_id is not null;
create index house_notices_org_created on core.house_notices (org_id, created_at desc);

alter table core.house_notices enable row level security;
alter table core.house_notices force row level security;
create policy house_notices_own_org on core.house_notices
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Обращение внешней системы ведёт либо к задаче, либо к оповещению.
alter table integration.calls add column notice_id uuid references core.house_notices (id);
alter table integration.calls add constraint calls_has_target check (task_id is not null or notice_id is not null);
