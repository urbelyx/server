-- «В реестре с»: когда лицевой счёт впервые попал в реестр должников (долг за прошлые месяцы или отключённый свет),
-- как first_seen_at старой системы. Только добавления.
create table integration.debt_first_seen (
  org_id uuid not null references core.organizations (id),
  connector text not null,
  account_external_id text not null,
  first_seen_at timestamptz not null,
  primary key (org_id, connector, account_external_id)
);
alter table integration.debt_first_seen enable row level security;
alter table integration.debt_first_seen force row level security;
create policy debt_first_seen_own_org on integration.debt_first_seen
  using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
  with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

-- Уже выгруженные снимки: время чтения самого раннего действующего или заменённого снимка, где счёт был в реестре.
-- До начала выгрузки истории нет, поэтому у всех счетов первого снимка дата = дата первого снимка.
insert into integration.debt_first_seen (org_id, connector, account_external_id, first_seen_at)
select s.org_id, s.connector, d.account_external_id, min(s.read_at)
from integration.debts d join integration.debt_snapshots s on s.id = d.snapshot_id
where s.status in ('current', 'replaced')
  and ((d.amount > 0 and coalesce(d.overdue_months, 0) >= 1) or d.power_off_since is not null)
group by s.org_id, s.connector, d.account_external_id
on conflict do nothing;
