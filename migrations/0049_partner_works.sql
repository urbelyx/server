-- Работу по нашей заявке делает другая организация (решение владельца 25.12.2026): заявка при этом открыта, результат проверяет наш сотрудник.
-- Прежние передачи с закрытием — core.partner_referrals, они не меняются. Законченные работы остаются историей.
create table core.partner_works (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references core.organizations (id),
  task_id uuid not null references core.tasks (id),
  partner_id uuid not null,
  accepted_by text not null check (length(accepted_by) between 1 and 200),
  accepted_at timestamptz not null,
  note text check (length(note) between 1 and 2000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  ended_by uuid,
  -- finished, refused, silent — отметил человек; closed — заявку сдали, закрыли или отменили.
  outcome text check (outcome in ('finished', 'refused', 'silent', 'closed')),
  check ((ended_at is null) = (outcome is null)),
  check (ended_by is null or ended_at is not null),
  foreign key (org_id, partner_id) references core.partner_orgs (org_id, id),
  foreign key (org_id, created_by) references core.people (org_id, id),
  foreign key (org_id, ended_by) references core.people (org_id, id)
);
-- Двое отдают одновременно: сейчас по заявке работает одна организация.
create unique index partner_works_one_active on core.partner_works (task_id) where ended_at is null;
create index partner_works_task on core.partner_works (task_id, created_at);

alter table core.partner_works enable row level security;
alter table core.partner_works force row level security;
create policy partner_works_own_org on core.partner_works
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
