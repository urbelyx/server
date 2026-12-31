-- Расход ИИ: предел на сутки, вписанный остаток ключа, учёт обращений (договор 0.68.0, просьба владельца 31.12.2026). Две новые таблицы, прежние не меняются.
-- Прежняя версия ядра с этой базой работает: о таблицах она не знает.
create table channel.ai_budget (
  org_id uuid primary key references core.organizations (id),
  -- Токены ключа, как их считает кабинет ИИ-сервиса.
  -- Миллион — от зацикливания, не ради экономии: слова одного жителя стоят около 400, в день большой аварии ИИ нужнее всего.
  daily_tokens integer not null default 1000000 check (daily_tokens between 1000 and 1000000000),
  -- Сколько токенов ключа стоит один токен модели: 0,3 — у нынешней модели (GET /models сервиса, проверено 31.12.2026).
  token_rate double precision not null default 0.3 check (token_rate between 0.001 and 100),
  warn_percent integer not null default 20 check (warn_percent between 1 and 90),
  -- Остаток, который вписал администратор, и когда: расход вычитается от этого времени.
  balance_tokens integer check (balance_tokens between 0 and 2000000000),
  balance_at timestamptz,
  -- Остаток по ответу самого сервиса и когда он это сказал.
  service_tokens bigint check (service_tokens >= 0),
  service_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((balance_tokens is null) = (balance_at is null))
);
alter table channel.ai_budget enable row level security;
alter table channel.ai_budget force row level security;
create policy ai_budget_own_org on channel.ai_budget
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Каждое обращение к ИИ-сервису: сколько токенов и чем кончилось. Ни текста, ни человека, ни заявки здесь нет.
create table channel.ai_calls (
  id bigint generated always as identity primary key,
  org_id uuid not null references core.organizations (id),
  at timestamptz not null default clock_timestamp(),
  -- Слова жителя, домовой чат, подсказка по заявке.
  purpose text not null check (purpose in ('resident', 'house', 'task')),
  error text check (error ~ '^[a-z_]{1,40}$'),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0)
);
create index ai_calls_org_at on channel.ai_calls (org_id, at);
alter table channel.ai_calls enable row level security;
alter table channel.ai_calls force row level security;
create policy ai_calls_own_org on channel.ai_calls
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
