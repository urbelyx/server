-- Организации платформы. В каждой строке данных дальше — номер организации.
create schema if not exists core;

create table core.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  created_at timestamptz not null default now()
);
