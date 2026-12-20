-- Что просят экраны старого приложения (договор 0.25.0). Только добавления.
alter table core.services add column phone text check (length(phone) <= 32);
-- MAX сотрудника: чат для проверочного сообщения и время последней проверки.
alter table core.staff_messengers add column chat_id text;
alter table core.staff_messengers add column last_test_at timestamptz;
-- Фото: размеры и отчёт о выполнении, к которому оно относится.
alter table core.task_photos add column width integer check (width > 0);
alter table core.task_photos add column height integer check (height > 0);
alter table core.task_photos add column note_id uuid references core.task_notes (id);
-- Вход через MAX: отпечаток числа, которое сотрудник выбирает в боте.
alter table auth.messenger_logins add column match_code text check (match_code ~ '^\d{2}$');

create function auth.start_messenger_login_match(
  p_request bytea, p_code bytea, p_channel text, p_device_id text, p_device_name text, p_until timestamptz, p_match text)
returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp as $$
  insert into auth.messenger_logins (request_hash, code_hash, channel, device_id, device_name, expires_at, match_code)
  values (p_request, p_code, p_channel, p_device_id, p_device_name, p_until, p_match)
$$;
revoke all on function auth.start_messenger_login_match(bytea, bytea, text, text, text, timestamptz, text) from public;

-- Бот: число и устройство ожидающего входа (чтобы показать сотруднику три числа на выбор).
create function auth.messenger_login_match(p_code bytea, p_channel text)
returns table (match_code text, device_name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select m.match_code, coalesce(m.device_name, '') from auth.messenger_logins m
  where m.code_hash = p_code and m.channel = p_channel and m.state = 'pending' and m.expires_at > now()
$$;
revoke all on function auth.messenger_login_match(bytea, text) from public;
