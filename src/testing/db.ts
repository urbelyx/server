// Общая подготовка проверок на настоящей базе. Данные выдуманные.
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../app.ts';
import { migrate } from '../db/migrate.ts';
import type { IdentityProvider } from '../modules/auth/index.ts';

export const url = process.env.DATABASE_URL;
if (!url && process.env.CI) throw new Error('В CI нужен DATABASE_URL');

const APP_ROLE = 'urbelyx_app_test';
const APP_PASSWORD = 'test-only-not-secret';

/** Ключ проверки: «организация:идентификатор». Настоящий способ входа ещё не выбран. */
export const testIdentity: IdentityProvider = {
  verify: async (token) => {
    const [orgId, subject] = token.split(':');
    return orgId && subject ? { orgId, subject } : null;
  },
};

export const as = (orgId: string, subject: string) => ({ authorization: `Bearer ${orgId}:${subject}` });

/** Учётка программы без прав суперпользователя: только так правило строк базы действует и в проверках. */
async function ensureAppRole(admin: pg.Pool): Promise<void> {
  await admin.query(`do $$ begin create role ${APP_ROLE} login password '${APP_PASSWORD}';
    exception when duplicate_object then null; end $$`);
  await admin.query(`grant usage on schema core, audit to ${APP_ROLE};
    grant select, insert, update, delete on all tables in schema core to ${APP_ROLE};
    grant select, insert on audit.journal to ${APP_ROLE};`);
}

export interface TestDb {
  admin: pg.Pool;
  appPool: pg.Pool;
  app: FastifyInstance;
  close(): Promise<void>;
}

export async function setupDb(): Promise<TestDb> {
  const admin = new pg.Pool({ connectionString: url });
  await migrate(admin);
  await ensureAppRole(admin);
  const appUrl = new URL(url!);
  appUrl.username = APP_ROLE;
  appUrl.password = APP_PASSWORD;
  const appPool = new pg.Pool({ connectionString: appUrl.toString() });
  const app = buildApp({ pool: appPool, identity: testIdentity });
  await app.ready();
  const close = async () => {
    await app.close();
    await appPool.end();
    await admin.end();
  };
  return { admin, appPool, app, close };
}

/** Новая организация с администратором (вход «admin»). */
export async function seedOrg(admin: pg.Pool, name: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(`insert into core.organizations (name) values ($1) returning id`, [
    name,
  ]);
  const orgId = rows[0]!.id;
  await admin.query(
    `insert into core.people (org_id, name, login_subject, roles) values ($1, 'Тест Админ', 'admin', '{admin}')`,
    [orgId],
  );
  return orgId;
}
