-- Где сотрудник оформлен (решение владельца 31.12.2026): простая отметка в карточке. Пусто — в самой организации.
-- На заявки, смены и права не влияет. Организация берётся из справочника core.partner_orgs (0042).
alter table core.people add column employer_id uuid;
alter table core.people add constraint people_employer_fk foreign key (org_id, employer_id) references core.partner_orgs (org_id, id);
create index people_employer on core.people (org_id, employer_id) where employer_id is not null;
