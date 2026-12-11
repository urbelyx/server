-- Журнал действий: только дозапись, чужие организации закрыты правилом строк.
create schema if not exists audit;

create table audit.journal (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  actor_id uuid,
  action text not null,
  object_type text not null,
  object_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index journal_org_created on audit.journal (org_id, created_at desc);

create function audit.forbid_change() returns trigger language plpgsql as $$
begin
  raise exception 'Журнал только для дозаписи';
end;
$$;

create trigger journal_append_only
  before update or delete on audit.journal
  for each row execute function audit.forbid_change();

alter table audit.journal enable row level security;
alter table audit.journal force row level security;

create policy journal_own_org on audit.journal
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
