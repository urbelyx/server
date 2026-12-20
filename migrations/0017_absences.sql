-- Отсутствия сотрудников (отпуск, больничный, командировка, отгул): отсутствующему ядро задачи само не отдаёт.
-- Только добавления.
create table core.absences (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  person_id uuid not null,
  kind text not null check (kind in ('vacation', 'sick', 'business_trip', 'day_off', 'other')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  note text check (length(note) <= 200),
  created_by uuid,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at and ends_at - starts_at <= interval '366 days'),
  foreign key (org_id, person_id) references core.people (org_id, id)
);
create index absences_person_time on core.absences (person_id, starts_at, ends_at);
alter table core.absences enable row level security;
alter table core.absences force row level security;
create policy absences_own_org on core.absences
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Журнал для людей: отбор по тому, кто сделал, и по одной записи — без полного просмотра.
create index journal_org_actor on audit.journal (org_id, actor_id, created_at desc);
create index journal_object on audit.journal (object_type, object_id);
