-- Короткий номер, версия против одновременной правки, итоги закрытия без выезда, передачи и возврата,
-- ключи операций (повтор действия без дубля). Только добавления.

-- Короткий номер задачи по порядку в организации («№1495»): выдаёт база при вставке.
alter table core.tasks add column number bigint;
create table core.task_numbers (
  org_id uuid primary key references core.organizations (id),
  last bigint not null check (last >= 0)
);
alter table core.task_numbers enable row level security;
alter table core.task_numbers force row level security;
create policy task_numbers_own_org on core.task_numbers
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Уже существующим задачам — номера по времени создания.
update core.tasks t set number = n.rn
from (select id, row_number() over (partition by org_id order by created_at, id) as rn from core.tasks) n
where n.id = t.id and t.number is null;
insert into core.task_numbers (org_id, last)
select org_id, max(number) from core.tasks group by org_id
on conflict (org_id) do nothing;
create unique index tasks_org_number on core.tasks (org_id, number);

create function core.task_assign_number() returns trigger language plpgsql as $$
begin
  if new.number is null then
    insert into core.task_numbers as c (org_id, last) values (new.org_id, 1)
    on conflict (org_id) do update set last = c.last + 1
    returning last into new.number;
  end if;
  return new;
end;
$$;
create trigger tasks_number before insert on core.tasks
  for each row execute function core.task_assign_number();

-- Версия растёт, когда меняется то, что видит человек: статус, исполнитель, служба, вид работ, срок.
-- Подъём по сроку и сведения внешней системы версию не меняют — иначе ложные отказы «уже изменили».
alter table core.tasks add column version integer not null default 1;
create function core.task_bump_version() returns trigger language plpgsql as $$
begin
  if (new.status, new.assignee_id, new.service_id, new.work_type_id, new.due_at)
     is distinct from (old.status, old.assignee_id, old.service_id, old.work_type_id, old.due_at) then
    new.version := old.version + 1;
  end if;
  return new;
end;
$$;
create trigger tasks_version before update on core.tasks
  for each row execute function core.task_bump_version();

-- Итоги: закрыта без выезда (консультация / решено по телефону), последняя причина возврата и передачи.
alter table core.tasks add column resolution_kind text
  check (resolution_kind in ('consultation', 'solved_by_phone'));
alter table core.tasks add column return_reason text check (length(return_reason) <= 500);
alter table core.tasks add column transfer_reason text check (length(transfer_reason) <= 500);

-- Ключи операций: повтор действия с тем же ключом возвращает первый ответ. Хранятся 7 дней.
create table core.operation_keys (
  org_id uuid not null references core.organizations (id),
  key text not null check (length(key) between 8 and 100),
  person_id uuid not null,
  operation text not null check (length(operation) <= 200),
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (org_id, key)
);
create index operation_keys_created on core.operation_keys (created_at);
alter table core.operation_keys enable row level security;
alter table core.operation_keys force row level security;
create policy operation_keys_own_org on core.operation_keys
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
