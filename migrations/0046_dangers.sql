-- Опасности отдельными записями (договор 0.44.0, решения владельца 24.12.2026): справочник видов, сами опасности и связь
-- «опасность — обращения». Только три новые таблицы, прежние строки не меняются: пометка на заявке и журнал ведутся как раньше,
-- по ним работает предыдущая версия ядра, если вернуться на неё.
-- Действующие аварии переносит само ядро при каждом запуске (modules/tasks/service/adopt.ts), поэтому возврат и повторное
-- обновление ничего не теряют.

-- Виды опасности. Новый вид — новая строка, структура базы не меняется. rank — от самой страшной; промежутки оставлены для новых.
create table core.danger_kinds (
  code text primary key check (code ~ '^[a-z][a-z_]{1,39}$'),
  title text not null check (length(title) between 1 and 80),
  rank integer not null unique,
  -- О людях: в другом обращении это может быть другой человек.
  about_people boolean not null default false
);

insert into core.danger_kinds (code, title, rank, about_people) values
  ('gas', 'газ', 100, false),
  ('carbon_monoxide', 'угарный газ', 200, false),
  ('trapped', 'человек не может выйти', 300, true),
  ('medical', 'человеку плохо', 400, true),
  ('fire', 'огонь или дым', 500, false),
  ('collapse', 'обрушение', 550, false),
  ('electric_water', 'вода у электричества', 600, false),
  ('electricity', 'искрит или бьёт током', 650, false),
  ('burst', 'прорыв горячей воды', 700, false),
  ('explosion', 'взрыв', 800, false),
  ('falling', 'что-то падает с дома', 820, false),
  ('open_shaft', 'открытый люк или шахта', 840, false),
  ('flood', 'сильно топит', 860, false),
  ('lift_trapped', 'застряли в лифте', 900, true),
  ('reported', 'житель сообщил об опасности', 1000, true),
  -- Не из слов: много обращений по одному дому.
  ('requests', 'много обращений по дому', 9000, false);

-- Одна самостоятельная опасность: свой номер, состояние, время, основание снятия. Строки не удаляются.
create table core.dangers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  kind text not null references core.danger_kinds (code),
  found_at timestamptz not null default clock_timestamp(),
  -- Когда о ней сказали в последний раз.
  last_at timestamptz not null default clock_timestamp(),
  -- Когда в последний раз понадобилось звать всех: обнаружена или стало хуже.
  alert_at timestamptz not null default clock_timestamp(),
  -- О чём люди ещё не знают: alert — позвать всех, repeat — сообщить принявшему. Пусто — всё сообщено.
  untold text check (untold in ('alert', 'repeat')),
  -- Первое повторное сообщение, после которого никто из сотрудников ещё ничего не сделал.
  repeat_at timestamptz,
  ended_at timestamptz,
  -- Пусто у законченной: закончило само ядро (заявок не осталось) — основание говорит, почему.
  ended_by uuid,
  ended_how text check (ended_how in ('resolved', 'dismissed', 'merged', 'closed')),
  basis text check (length(btrim(basis)) between 1 and 1000),
  merged_into uuid,
  unique (org_id, id),
  check (last_at >= found_at),
  check ((ended_at is null) = (ended_how is null)),
  check ((ended_at is null) = (basis is null)),
  check (ended_at is not null or ended_by is null),
  check ((ended_how is not distinct from 'merged') = (merged_into is not null)),
  check (merged_into is distinct from id),
  foreign key (org_id, ended_by) references core.people (org_id, id),
  foreign key (org_id, merged_into) references core.dangers (org_id, id)
);
create index dangers_open on core.dangers (org_id) where ended_at is null;
create index dangers_merged on core.dangers (merged_into) where merged_into is not null;

-- Какое обращение о какой опасности говорит и где она, если место назвали словами (адрес самой заявки сюда не пишется).
-- Объединили — строки повторяются у общей опасности, у прежней остаются; разделили — у прежней ставится left_at.
create table core.danger_reports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  danger_id uuid not null,
  task_id uuid not null,
  source text not null check (source in ('resident', 'call', 'staff', 'report', 'assistant', 'system')),
  entrance text check (length(entrance) between 1 and 10),
  floor text check (length(floor) between 1 and 10),
  premise text check (length(premise) between 1 and 10),
  spot text check (spot ~ '^[a-z_]{2,30}$'),
  first_at timestamptz not null default clock_timestamp(),
  last_at timestamptz not null default clock_timestamp(),
  -- Обращение оказалось о другой опасности, и почему: человек разделил, заявке исправили адрес, в ней назвали свою опасность.
  left_at timestamptz,
  left_basis text check (length(btrim(left_basis)) between 1 and 1000),
  check ((left_at is null) = (left_basis is null)),
  foreign key (org_id, danger_id) references core.dangers (org_id, id),
  foreign key (org_id, task_id) references core.tasks (org_id, id)
);
create index danger_reports_danger on core.danger_reports (danger_id);
create index danger_reports_task on core.danger_reports (task_id);

do $$
declare t text;
begin
  foreach t in array array['dangers', 'danger_reports'] loop
    execute format('alter table core.%I enable row level security', t);
    execute format('alter table core.%I force row level security', t);
    execute format(
      'create policy %I on core.%I using (org_id = nullif(current_setting(''app.org_id'', true), '''')::uuid)
       with check (org_id = nullif(current_setting(''app.org_id'', true), '''')::uuid)', t || '_own_org', t);
  end loop;
end $$;
