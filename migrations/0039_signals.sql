-- Сигналы сотрудникам (владелец, 23.12.2026): авария, просрочка, неизвестная тема, приёмка. Только добавления.
-- Сигнал живёт в базе, пока причина не ушла: сбой связи или телефона его не теряет.

create table core.signals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  kind text not null check (kind in ('emergency', 'overdue', 'not_taken', 'unclassified', 'review', 'not_accepted',
    'needs_manual', 'report_confirm', 'report_review', 'transfer_request', 'transfer_dispute')),
  -- О чём сигнал: задача, группа аварии или отчёт. Один открытый сигнал на вид и предмет.
  subject_id uuid not null,
  task_id uuid not null references core.tasks (id),
  service_id uuid not null references core.services (id),
  -- Личный сигнал: единственный получатель (report_confirm).
  person_id uuid,
  opened_at timestamptz not null default now(),
  -- Последняя пройденная ступень порядка; -1 — ещё никому не ушёл.
  step smallint not null default -1,
  round integer not null default 0,
  next_at timestamptz not null default now(),
  accepted_by uuid,
  accepted_at timestamptz,
  -- Принял на смене: с концом смены сигнал переходит следующему.
  accepted_on_duty boolean not null default false,
  handover_from uuid,
  confirmed_by uuid,
  confirmed_at timestamptz,
  reports integer not null default 1 check (reports >= 1),
  -- Обращений стало больше: сообщить ещё раз, не дожидаясь срока.
  bumped boolean not null default false,
  no_duty boolean not null default false,
  unreached boolean not null default false,
  ended_at timestamptz,
  end_reason text,
  check ((accepted_by is null) = (accepted_at is null)),
  foreign key (org_id, person_id) references core.people (org_id, id),
  foreign key (org_id, accepted_by) references core.people (org_id, id),
  foreign key (org_id, handover_from) references core.people (org_id, id),
  foreign key (org_id, confirmed_by) references core.people (org_id, id)
);
create unique index signals_one_open on core.signals (org_id, kind, subject_id) where ended_at is null;
create index signals_due on core.signals (org_id, next_at) where ended_at is null;
create index signals_task on core.signals (task_id);
create index signals_ended on core.signals (org_id, ended_at desc) where ended_at is not null;

-- Кому и почему ушёл сигнал. Одна строка — одно обращение к человеку (ступень или повтор).
create table core.signal_recipients (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  signal_id uuid not null references core.signals (id),
  person_id uuid not null,
  step smallint not null,
  round integer not null,
  reason text not null,
  created_at timestamptz not null default now(),
  -- Отправка на телефон: повторяется, пока не ушло и сигнал никто не принял.
  attempts integer not null default 0,
  try_at timestamptz not null default now(),
  sent_at timestamptz,
  outcome text check (outcome in ('sent', 'no_device', 'expired')),
  unique (signal_id, round, person_id),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index signal_recipients_person on core.signal_recipients (person_id, signal_id);
create index signal_recipients_todo on core.signal_recipients (org_id, try_at) where outcome is null;

do $$
declare t text;
begin
  foreach t in array array['signals', 'signal_recipients'] loop
    execute format('alter table core.%I enable row level security', t);
    execute format('alter table core.%I force row level security', t);
    execute format($p$create policy %I on core.%I
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$, t || '_own_org', t);
  end loop;
end $$;

-- Порядок и сроки сигналов организации; пусто — по умолчанию.
alter table core.org_settings add column signal_rules jsonb;

-- С какого времени действует новый порядок. Уже просроченное до обновления сигналов не создаёт, только попадает в сводку.
alter table core.organizations add column signals_since timestamptz not null default now();

alter table core.tasks
  add column hazard text check (hazard in ('gas', 'carbon_monoxide', 'trapped', 'medical', 'fire', 'electric_water', 'burst',
    'explosion', 'lift_trapped', 'reported')),
  -- Обращение, каким оно пришло: правка описания и указание вида работ его не меняют.
  add column original_text text,
  add column original_topic text,
  -- Кто сейчас разбирает задачу с нераспознанной темой.
  add column triage_by uuid,
  add column triage_at timestamptz,
  -- Когда ядро приняло «выполнено»: отсюда считается ожидание приёмки.
  add column done_at timestamptz,
  add constraint tasks_triage_person foreign key (org_id, triage_by) references core.people (org_id, id),
  add constraint tasks_triage_pair check ((triage_by is null) = (triage_at is null));

-- Уже выполненные задачи: время последней отметки «выполнено» из журнала.
update core.tasks t set done_at = j.at
  from (select object_id, max(created_at) as at from audit.journal where object_type = 'task' and action = 'tasks.complete' group by object_id) j
  where t.status = 'done' and j.object_id = t.id::text;

create index tasks_done_waiting on core.tasks (org_id, done_at) where status = 'done';
