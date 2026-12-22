-- Разговор с жителем после подачи заявки: переписка по задаче, фото жителя, оценка, часы приёма бота. Только добавления.
-- Житель написал, сотрудник ещё не ответил (отбор «житель написал» в панели).
alter table core.tasks add column resident_waiting boolean not null default false;
create index tasks_resident_waiting on core.tasks (org_id) where resident_waiting;
alter table core.org_settings add column bot_hours jsonb;
-- Фото, присланные до разбора сообщения (ждут вместе с текстом, пока житель дописывает).
alter table channel.dialogs add column pending_photos uuid[] not null default '{}';

create table channel.task_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  side text not null check (side in ('resident', 'staff')),
  kind text not null default 'message' check (kind in ('message', 'call_request')),
  text text check (length(text) between 1 and 2000),
  author_id uuid,
  created_at timestamptz not null default clock_timestamp()
);
create index task_messages_task on channel.task_messages (task_id, created_at);

-- Файл лежит на диске (PHOTOS_DIR), здесь только сведения. message_id пуст — фото ещё не в заявке.
create table channel.photos (
  id uuid primary key,
  org_id uuid not null references core.organizations (id),
  channel text not null check (channel in ('max')),
  event_id text not null,
  idx integer not null check (idx between 0 and 9),
  message_id uuid references channel.task_messages (id),
  size_bytes integer not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  width integer check (width > 0),
  height integer check (height > 0),
  created_at timestamptz not null default clock_timestamp(),
  unique (org_id, channel, event_id, idx)
);
create index photos_message on channel.photos (message_id) where message_id is not null;
create index photos_loose on channel.photos (org_id, created_at) where message_id is null;

create table channel.task_ratings (
  task_id uuid primary key references core.tasks (id),
  org_id uuid not null references core.organizations (id),
  resident_id uuid not null references channel.residents (id),
  score integer not null check (score between 1 and 5),
  comment text check (length(comment) between 1 and 2000),
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['task_messages', 'photos', 'task_ratings'] loop
    execute format('alter table channel.%I enable row level security', t);
    execute format('alter table channel.%I force row level security', t);
    execute format($p$create policy %I on channel.%I
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$, t || '_own_org', t);
  end loop;
end $$;
