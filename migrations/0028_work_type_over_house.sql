-- Договор 0.26.0: служба вида работ важнее участка дома (галочка на виде работ). Только добавление.
alter table core.work_types add column over_house boolean not null default false;
