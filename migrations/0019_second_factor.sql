-- Второй шаг входа: код из приложения-аутентификатора (TOTP). Только добавления.
-- Секрет хранится зашифрованным ключом из окружения (TWO_FACTOR_KEY), без ключа — как есть.
alter table auth.credentials add column totp_secret text;
alter table auth.credentials add column totp_enabled_at timestamptz;
alter table auth.credentials add column totp_last_step bigint;

-- Роли, для которых второй шаг обязателен. По умолчанию — ни для каких (включает администратор организации).
alter table core.org_settings add column second_factor_roles text[] not null default '{}';

-- Журнал попыток: новый итог wrong_code (неверный код второго шага). Старые значения остаются допустимыми.
alter table auth.login_events drop constraint login_events_result_check;
alter table auth.login_events add constraint login_events_result_check
  check (result in ('success', 'wrong_password', 'wrong_code', 'locked'));
