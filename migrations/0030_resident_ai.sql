-- Разбор текста жителя помощником (ИИ): галочка организации и очередь запросов. Только добавления.
-- В очереди лежит только обезличенный текст (телефоны, адреса, квартиры, имена заменены метками).
alter table core.org_settings add column resident_ai boolean not null default false;

create table channel.ai_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  dialog_id uuid not null references channel.dialogs (id),
  -- Сколько сообщений жителя было в разборе: дописал — запрос устарел.
  batch integer not null check (batch >= 1),
  text text not null check (length(text) between 1 and 1500),
  status text not null default 'waiting' check (status in ('waiting', 'taken', 'answered', 'failed', 'late', 'stale')),
  created_at timestamptz not null default clock_timestamp(),
  deadline_at timestamptz not null,
  taken_at timestamptz,
  answered_at timestamptz,
  result jsonb,
  error text check (error ~ '^[a-z_]{1,40}$'),
  model text check (length(model) <= 80),
  latency_ms integer,
  input_tokens integer,
  output_tokens integer
);
create index ai_requests_waiting on channel.ai_requests (org_id, created_at) where status = 'waiting';
create index ai_requests_dialog on channel.ai_requests (dialog_id, created_at desc);
alter table channel.ai_requests enable row level security;
alter table channel.ai_requests force row level security;
create policy ai_requests_own_org on channel.ai_requests
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
