-- Домовые чаты: привязка чата к дому, временная очередь обезличенных сообщений, пачки помощнику (ИИ), сводка тем на 7 дней,
-- пометка задачи «Создано ИИ». Переписка не хранится: сообщения удаляются после разбора. Только добавления.

alter table core.org_settings
  add column house_chats boolean not null default false,
  add column house_chat_reporters integer not null default 3 check (house_chat_reporters between 2 and 50),
  add column house_chat_hazard_reporters integer not null default 2 check (house_chat_hazard_reporters between 1 and 50),
  add column house_chat_window_minutes integer not null default 120 check (house_chat_window_minutes between 15 and 1440),
  add column house_chat_daily_tasks integer not null default 3 check (house_chat_daily_tasks between 1 and 50);

alter table core.tasks
  add column ai_created boolean not null default false,
  -- За сколько обращений считается задача в «возможной аварии» (домовой чат — разные жители).
  add column reports integer not null default 1 check (reports between 1 and 1000);

create table channel.house_chats (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  channel text not null check (channel in ('max')),
  chat_id text not null check (length(chat_id) between 1 and 64),
  title text check (length(title) <= 200),
  house_id uuid,
  hidden boolean not null default false,
  bot_present boolean not null default true,
  -- Соль для отпечатка автора: по отпечатку нельзя узнать человека и сравнить его между чатами.
  salt text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  -- Когда разбирать накопленное; urgent — в сообщениях признаки опасности; attempts — неудачи помощника подряд.
  process_after timestamptz,
  urgent boolean not null default false,
  attempts smallint not null default 0,
  last_message_at timestamptz,
  linked_at timestamptz,
  linked_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, channel, chat_id),
  foreign key (org_id, house_id) references core.houses (org_id, id),
  check (not (hidden and house_id is not null))
);
create index house_chats_house on channel.house_chats (org_id, house_id) where house_id is not null;
create index house_chats_due on channel.house_chats (org_id, process_after) where process_after is not null;

create table channel.house_chat_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  house_chat_id uuid not null references channel.house_chats (id),
  -- Темы, показанные помощнику: T1 — первая и так далее.
  topic_ids uuid[] not null default '{}',
  status text not null default 'taken' check (status in ('taken', 'answered', 'failed', 'late', 'stale')),
  created_at timestamptz not null default clock_timestamp(),
  deadline_at timestamptz not null,
  answered_at timestamptz,
  error text check (error ~ '^[a-z_]{1,40}$'),
  model text check (length(model) <= 80),
  latency_ms integer,
  input_tokens integer,
  output_tokens integer
);
-- По чату одна пачка у помощника за раз.
create unique index house_chat_batches_live on channel.house_chat_batches (house_chat_id) where status = 'taken';
create index house_chat_batches_created on channel.house_chat_batches (org_id, created_at);

create table channel.house_chat_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  house_chat_id uuid not null references channel.house_chats (id),
  -- Порядок сообщений.
  seq bigint generated always as identity,
  author_key text not null check (author_key ~ '^[0-9a-f]{32}$'),
  -- Обезличенный текст: телефоны, адреса, квартиры и имена заменены метками.
  text text not null check (length(text) between 1 and 400),
  sent_at timestamptz not null,
  batch_id uuid references channel.house_chat_batches (id),
  created_at timestamptz not null default clock_timestamp()
);
create index house_chat_messages_chat on channel.house_chat_messages (house_chat_id, seq);
create index house_chat_messages_created on channel.house_chat_messages (org_id, created_at);

create table channel.house_chat_topics (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  house_chat_id uuid not null references channel.house_chats (id),
  problem text check (problem ~ '^[a-z_]{2,40}$'),
  summary text not null check (length(summary) between 1 and 200),
  zone text not null default 'unclear' check (zone ~ '^[a-z_]{2,40}$'),
  hazard boolean not null default false,
  confidence numeric(3, 2) not null default 0 check (confidence between 0 and 1),
  -- open — пишут; resolved — жители говорят, что решено; task — есть задача; muted — задачу отменили; closed — закончено.
  status text not null check (status in ('open', 'resolved', 'task', 'muted', 'closed')),
  status_at timestamptz not null default now(),
  reason text check (reason in ('few_reporters', 'low_confidence', 'not_present', 'daily_limit')),
  -- Кто писал: [{"key": отпечаток, "at": время}], по одному на человека.
  reporters jsonb not null default '[]' check (jsonb_typeof(reporters) = 'array' and jsonb_array_length(reporters) <= 50),
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  task_id uuid references core.tasks (id),
  task_created_at timestamptz,
  check (task_id is null or task_created_at is not null)
);
create index house_chat_topics_chat on channel.house_chat_topics (house_chat_id, last_at desc);
create index house_chat_topics_task on channel.house_chat_topics (task_id) where task_id is not null;

do $$
declare t text;
begin
  foreach t in array array['channel.house_chats', 'channel.house_chat_batches', 'channel.house_chat_messages', 'channel.house_chat_topics'] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format($p$create policy %I on %s
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$,
      replace(t, '.', '_') || '_own_org', t);
  end loop;
end $$;
