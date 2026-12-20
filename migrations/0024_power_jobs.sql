-- Отключение и подключение электроэнергии должникам: отметка «свет отключён» из учётной системы
-- и задача электромонтёру (что сделать, результат, «внесено в учётную систему»). Только добавления.
alter table integration.debts add column power_off_since date;

create table core.task_field_work (
  task_id uuid primary key references core.tasks (id),
  org_id uuid not null references core.organizations (id),
  kind text not null check (kind in ('cutoff', 'restore')),
  account_id uuid not null references integration.accounts (id),
  debt numeric(14, 2) not null,
  months integer not null,
  power_off_since date,
  notice_delivered_on date,
  notice_method text check (notice_method in ('hand', 'registered_mail', 'receipt', 'message', 'other')),
  outcome text check (outcome in ('done', 'no_access', 'refused', 'paid', 'meter_inside', 'unsafe', 'other')),
  meter_reading text check (length(meter_reading) <= 20),
  seal_number text check (length(seal_number) <= 40),
  result_at timestamptz,
  entered_at timestamptz,
  entered_by uuid,
  created_at timestamptz not null default now()
);
create index task_field_work_account on core.task_field_work (account_id, kind);
alter table core.task_field_work enable row level security;
alter table core.task_field_work force row level security;
create policy task_field_work_own_org on core.task_field_work
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
