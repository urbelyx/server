-- Фото к задаче (файлы на диске, здесь только сведения), устройства для уведомлений и отметки отправки.
-- Только добавления.

create table core.task_photos (
  id uuid primary key,
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  author_id uuid not null,
  content_type text not null check (content_type in ('image/jpeg', 'image/png')),
  size_bytes integer not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (org_id, author_id) references core.people (org_id, id)
);
create index task_photos_task on core.task_photos (task_id, created_at) where deleted_at is null;
alter table core.task_photos enable row level security;
alter table core.task_photos force row level security;
create policy task_photos_own_org on core.task_photos
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Устройство привязано к входу: вход закрыт или просрочен — уведомления не идут.
create table core.push_devices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  session_id uuid not null references auth.sessions (id),
  provider text not null check (provider in ('fcm')),
  token text not null check (length(token) between 20 and 4096),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, provider, token),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index push_devices_person on core.push_devices (person_id);
alter table core.push_devices enable row level security;
alter table core.push_devices force row level security;
create policy push_devices_own_org on core.push_devices
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Какие записи журнала уже разобраны для уведомлений: одно событие — одно уведомление, даже после перезапуска.
create table core.push_handled (
  org_id uuid not null references core.organizations (id),
  journal_id uuid not null,
  recipients integer not null default 0 check (recipients >= 0),
  sent integer not null default 0 check (sent >= 0),
  handled_at timestamptz not null default now(),
  primary key (org_id, journal_id)
);
create index push_handled_at on core.push_handled (handled_at);
alter table core.push_handled enable row level security;
alter table core.push_handled force row level security;
create policy push_handled_own_org on core.push_handled
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
