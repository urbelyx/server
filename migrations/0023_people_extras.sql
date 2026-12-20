-- Сотрудник: «не на связи» (отметка начальника) и специальности — как в старом приложении. Только добавления.
alter table core.people add column availability text not null default 'available'
  check (availability in ('available', 'offline'));
alter table core.people add column specialties text[] not null default '{}'
  check (cardinality(specialties) <= 9);
