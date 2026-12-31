-- Перевод сотрудника не стирает отработанные смены (порядок доделки до 11 января, пункт 8).
-- Раньше смена ссылалась на место в службе, поэтому убрать человека из службы, где он хоть раз дежурил, было нельзя.
-- Теперь смена ссылается на самого сотрудника. Строки не меняются и не удаляются: ссылка становится мягче.
-- Прежняя версия ядра работает как раньше, только перевод перестаёт отказывать из-за прошлых смен.
alter table core.duty_shifts
  add constraint duty_shifts_person_fkey foreign key (org_id, person_id) references core.people (org_id, id);
alter table core.duty_shifts drop constraint duty_shifts_person_id_service_id_fkey;
create index duty_shifts_person_time on core.duty_shifts (person_id, ends_at);
