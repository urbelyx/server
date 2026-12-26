-- Ожидание заявки: причина и день возврата (договор 0.51.0, решение владельца 26.12.2026). Одна новая таблица, прежние не меняются.
-- Ожидание — отметка на назначенной или начатой заявке, а не статус: срок, просрочка и напоминания идут как без него.
-- Прежняя версия ядра с этой базой работает: о таблице она не знает.
-- Строки не удаляются: это история, по ней видно, чего и сколько ждали. Продление — новая строка, прежняя закрыта с end_reason = extended.
create table core.task_waits (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  -- От чего зависит продолжение: житель, материал, другая служба, подрядчик, отключение или погода, решение и деньги, не успели.
  reason text not null check (reason in ('resident', 'material', 'other_service', 'contractor', 'shutdown', 'decision', 'no_time')),
  -- День возврата по времени организации.
  until date not null,
  note text check (length(note) between 1 and 200),
  set_by uuid not null,
  set_at timestamptz not null default now(),
  ended_at timestamptz,
  -- Пусто у законченного — кончила программа: пришёл день, началась авария.
  ended_by uuid,
  end_reason text check (end_reason in ('done', 'returned', 'cancelled', 'expired', 'extended', 'moved', 'danger')),
  check ((ended_at is null) = (end_reason is null)),
  check (ended_by is null or ended_at is not null),
  foreign key (org_id, set_by) references core.people (org_id, id),
  foreign key (org_id, ended_by) references core.people (org_id, id)
);
-- Двое откладывают одновременно: действующее ожидание у заявки одно.
create unique index task_waits_one_active on core.task_waits (task_id) where ended_at is null;
create index task_waits_active_until on core.task_waits (org_id, until) where ended_at is null;
create index task_waits_task on core.task_waits (task_id, set_at);

alter table core.task_waits enable row level security;
alter table core.task_waits force row level security;
create policy task_waits_own_org on core.task_waits
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
