-- Передача задачи между службами с подтверждением (решения владельца 23.12). Только добавления.
-- Строки не удаляются: это история передач. kind — задел: привлечь вторую службу к той же задаче (assist)
-- можно будет отдельным видом, не трогая передачу ответственности.
create table core.task_handovers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  kind text not null default 'handover' check (kind in ('handover')),
  state text not null check (state in ('waiting', 'dispute', 'accepted', 'settled', 'withdrawn', 'closed')),
  cause text check (cause in ('declined', 'no_answer', 'nobody', 'repeat', 'direct')),
  from_service_id uuid not null,
  to_service_id uuid not null,
  reason text not null check (length(reason) between 1 and 500),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  respond_by timestamptz,
  -- Диспетчер уже знает о передаче задачи с пометкой «возможная авария».
  emergency_told boolean not null default false,
  answered_by uuid,
  answered_at timestamptz,
  answer_reason text check (length(answer_reason) between 1 and 500),
  decided_by uuid,
  decided_at timestamptz,
  decided_service_id uuid,
  decision_reason text check (length(decision_reason) between 1 and 500),
  -- Кто вёл задачу в момент передачи: он ещё может дописать отчёт.
  former_assignee_id uuid,
  check (from_service_id <> to_service_id),
  check (state <> 'waiting' or respond_by is not null),
  check ((state = 'settled') = (decided_by is not null)),
  foreign key (org_id, from_service_id) references core.services (org_id, id),
  foreign key (org_id, to_service_id) references core.services (org_id, id),
  foreign key (org_id, decided_service_id) references core.services (org_id, id),
  foreign key (org_id, requested_by) references core.people (org_id, id),
  foreign key (org_id, former_assignee_id) references core.people (org_id, id)
);
-- Два начальника одновременно: открытая передача у задачи одна.
create unique index task_handovers_one_open on core.task_handovers (task_id, kind) where state in ('waiting', 'dispute');
create index task_handovers_task on core.task_handovers (task_id, requested_at);
create index task_handovers_open on core.task_handovers (org_id, respond_by) where state in ('waiting', 'dispute');
create index task_handovers_done on core.task_handovers (org_id, requested_at desc, id desc);

alter table core.task_handovers enable row level security;
alter table core.task_handovers force row level security;
create policy task_handovers_own_org on core.task_handovers
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

alter table core.org_settings
  add column handover_minutes integer not null default 30 check (handover_minutes between 5 and 1440),
  add column handover_emergency_minutes integer not null default 10 check (handover_emergency_minutes between 1 and 240);
