-- Распределение заявок: предложение двум наименее загруженным подходящим исполнителям (согласовано владельцем 23.12).
-- Только добавления. Без галочки org_settings.task_offers (по умолчанию снята) всё работает по-прежнему.
alter table core.org_settings add column task_offers boolean not null default false;

-- Правила предложения у службы: скольким сразу, минуты от первого предложения, остаток смены, предел неотвеченных.
alter table core.services add column offer_count smallint not null default 2 check (offer_count between 1 and 10);
alter table core.services add column offer_widen_minutes smallint not null default 5 check (offer_widen_minutes between 1 and 240);
alter table core.services add column offer_alert_minutes smallint not null default 10 check (offer_alert_minutes between 2 and 480);
alter table core.services add column offer_min_shift_minutes smallint not null default 60 check (offer_min_shift_minutes between 0 and 720);
alter table core.services add column offer_max_pending smallint not null default 3 check (offer_max_pending between 1 and 20);

-- Кому подходит работа и сколько она весит в загрузке. Специальностей нет и работа не универсальная — распределяет человек.
alter table core.work_types add column specialties text[] not null default '{}' check (cardinality(specialties) <= 9);
alter table core.work_types add column universal boolean not null default false;
alter table core.work_types add column complexity smallint not null default 2 check (complexity between 1 and 3);
-- Сложность этой заявки, если её поправил человек; пусто — по виду работ.
alter table core.tasks add column complexity smallint check (complexity between 1 and 3);

create unique index tasks_org_id on core.tasks (org_id, id);

-- Подбор исполнителя: одна строка на заявку, cycle растёт при каждом новом подборе (существенное изменение заявки).
create table core.task_dispatch (
  task_id uuid primary key,
  org_id uuid not null references core.organizations (id),
  cycle integer not null default 1,
  state text not null check (state in ('queued', 'waiting_shift', 'offering', 'alerted', 'manual', 'closed')),
  -- Когда фоновой проверке вернуться к заявке; пусто — нечего ждать.
  next_run_at timestamptz,
  -- До этого времени подбор сам отвечает за заявку: подъём «не взяли» молчит. Истекает и при зависшей проверке.
  active_until timestamptz,
  -- От этого времени считается «не взяли»: начало смены или первое предложение.
  counting_from timestamptz,
  first_offer_at timestamptz,
  widened_at timestamptz,
  waiting_until timestamptz,
  -- Причины, о которых людям уже сообщили в этом подборе (о каждой — один раз).
  alerts text[] not null default '{}',
  reason text,
  started_at timestamptz not null default now(),
  closed_at timestamptz,
  foreign key (org_id, task_id) references core.tasks (org_id, id)
);
create index task_dispatch_due on core.task_dispatch (org_id, next_run_at) where next_run_at is not null;

create table core.task_offers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  task_id uuid not null,
  person_id uuid not null,
  cycle integer not null,
  status text not null default 'offered' check (status in ('offered', 'accepted', 'declined', 'withdrawn')),
  reason text check (reason in ('busy', 'not_mine', 'no_parts', 'shift_ends', 'other')),
  comment text check (length(comment) <= 300),
  offered_at timestamptz not null,
  -- После этого времени предложение не считается в загрузке; принять ещё можно, пока заявку никто не взял.
  expires_at timestamptz not null,
  answered_at timestamptz,
  unique (task_id, cycle, person_id),
  foreign key (org_id, task_id) references core.tasks (org_id, id),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index task_offers_person on core.task_offers (person_id, offered_at desc);
create index task_offers_pending on core.task_offers (org_id, person_id) where status = 'offered';
-- Заявку принимает один: второе принятие в том же подборе база не пропустит.
create unique index task_offers_one_accepted on core.task_offers (task_id, cycle) where status = 'accepted';

alter table core.task_dispatch enable row level security;
alter table core.task_dispatch force row level security;
create policy task_dispatch_own_org on core.task_dispatch
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
alter table core.task_offers enable row level security;
alter table core.task_offers force row level security;
create policy task_offers_own_org on core.task_offers
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
