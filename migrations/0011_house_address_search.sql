-- Поиск дома по тексту адреса: нормализованный адрес и слова адреса без сокращений (считает программа при приёме).
alter table integration.houses add column address_norm text;
alter table integration.houses add column address_tokens text[];
create index houses_address_tokens on integration.houses using gin (address_tokens);
