import type { Queryable } from './pool.ts';

const ROLE = /^[a-z_][a-z0-9_]{2,62}$/;

/**
 * Права учётке программы. Выполняет владелец таблиц (учётка миграций) после каждой миграции:
 * «на все таблицы» действует только на уже созданные, поэтому выдаём заново каждый раз.
 * Учётка программы — не суперпользователь и не владелец: иначе правило строк базы не действует.
 */
export async function grantApp(db: Queryable, role: string): Promise<void> {
  if (!ROLE.test(role)) throw new Error('Имя учётки программы: латиница, цифры, _');
  await db.query(`grant usage on schema core, audit, auth, integration, channel to ${role};
    grant select, insert, update, delete on all tables in schema core to ${role};
    grant select, insert, update on all tables in schema auth to ${role};
    grant delete on auth.login_events, auth.login_codes, auth.login_challenges to ${role};
    grant select, insert on audit.journal to ${role};
    grant select, insert, update, delete on all tables in schema integration to ${role};
    grant select, insert, update, delete on all tables in schema channel to ${role};
    grant execute on function auth.credential_for_login(text), auth.session_for_token(bytea),
      auth.agent_for_token(bytea), auth.connector_for_token(bytea), auth.take_login_code(bytea), auth.challenge_for(bytea),
      auth.start_messenger_login(bytea, bytea, text, text, text, timestamptz),
      auth.decide_messenger_login(bytea, text, uuid, uuid, text, text), auth.poll_messenger_login(bytea),
      auth.start_messenger_login_match(bytea, bytea, text, text, text, timestamptz, text), auth.messenger_login_match(bytea, text) to ${role};`);
}
