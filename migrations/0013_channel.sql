-- Канал жителей (мессенджер) и справка бота. Только добавления.
-- Ключ подключения получает роль: agent — агент учётной системы, messenger — бот мессенджера.
alter table auth.agent_keys add column role text not null default 'agent' check (role in ('agent', 'messenger'));

create function auth.connector_for_token(p_hash bytea)
returns table (agent_id uuid, org_id uuid, name text, role text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select k.id, k.org_id, k.name, k.role from auth.agent_keys k where k.token_hash = p_hash and k.revoked_at is null
$$;
revoke all on function auth.connector_for_token(bytea) from public;

create schema if not exists channel;

-- Житель в мессенджере: имя из мессенджера, телефон (подтверждённый кнопкой — verified), последний адрес.
create table channel.residents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  channel text not null check (channel in ('max')),
  external_id text not null check (length(external_id) between 1 and 64),
  name text check (length(name) <= 200),
  phone text check (length(phone) <= 32),
  phone_verified boolean not null default false,
  last_address jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, channel, external_id)
);

-- Принятые события: повтор того же события не обрабатывается.
create table channel.events (
  org_id uuid not null references core.organizations (id),
  channel text not null,
  event_id text not null,
  received_at timestamptz not null default now(),
  primary key (org_id, channel, event_id)
);

-- Диалог с жителем: состояние черновика заявки и сообщения, ждущие разбора (пауза, пока житель дописывает).
create table channel.dialogs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  channel text not null,
  chat_id text not null check (length(chat_id) between 1 and 64),
  resident_id uuid not null references channel.residents (id),
  state jsonb not null default '{}'::jsonb,
  pending text[] not null default '{}',
  process_after timestamptz,
  updated_at timestamptz not null default now(),
  unique (org_id, channel, chat_id)
);
create index dialogs_due on channel.dialogs (org_id, process_after) where process_after is not null;

-- Ответы жителям, которые бот забирает и отправляет. По одному диалогу — строго по порядку.
create table channel.outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  channel text not null,
  chat_id text not null,
  text text not null check (length(text) between 1 and 4000),
  buttons jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  leased_until timestamptz,
  attempts integer not null default 0,
  sent_at timestamptz,
  failed_at timestamptz,
  error text check (length(error) <= 200)
);
create index outbox_waiting on channel.outbox (org_id, chat_id, created_at) where sent_at is null and failed_at is null;

-- Заявка, поданная через мессенджер: кому сообщать о ходе работ.
create table channel.task_links (
  task_id uuid primary key references core.tasks (id),
  org_id uuid not null references core.organizations (id),
  channel text not null,
  chat_id text not null,
  resident_id uuid not null references channel.residents (id),
  -- Короткий номер заявки для жителя, свой у каждой организации.
  number integer not null check (number > 0),
  notified_status text not null default 'new',
  created_at timestamptz not null default now(),
  unique (org_id, number)
);
create index task_links_resident on channel.task_links (resident_id, created_at desc);

-- Справка бота: готовые ответы организации. Бот отвечает только темами со статусом agreed.
create table channel.reference_topics (
  org_id uuid not null references core.organizations (id),
  code text not null check (code ~ '^[a-z0-9_]{1,40}$'),
  title text not null check (length(title) between 1 and 200),
  hint text check (length(hint) <= 300),
  answer text check (length(answer) <= 2000),
  buttons text[] not null default '{}',
  status text not null check (status in ('draft', 'agreed', 'off')),
  updated_at timestamptz not null default now(),
  primary key (org_id, code),
  check (status <> 'agreed' or answer is not null)
);

do $$
declare t text;
begin
  foreach t in array array['residents', 'events', 'dialogs', 'outbox', 'task_links', 'reference_topics'] loop
    execute format('alter table channel.%I enable row level security', t);
    execute format('alter table channel.%I force row level security', t);
    execute format($p$create policy %I on channel.%I
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$, t || '_own_org', t);
  end loop;
end $$;
