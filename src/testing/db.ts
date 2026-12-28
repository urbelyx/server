// Общая подготовка проверок на настоящей базе. Данные выдуманные, пароли только для проверок.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../app.ts';
import { grantApp } from '../db/grants.ts';
import { migrate } from '../db/migrate.ts';
import type { Queryable } from '../db/pool.ts';
import { hashPassword } from '../modules/auth/index.ts';

export const url = process.env.DATABASE_URL;
if (!url && process.env.CI) throw new Error('В CI нужен DATABASE_URL');

const APP_ROLE = 'urbelyx_app_test';
const APP_PASSWORD = 'test-only-not-secret';
export const PASSWORD = 'test-password-1';

/** Учётка одна на весь сервер базы: её могут заводить сразу два прогона. Учётка программы без прав суперпользователя и не владелец таблиц: так правило строк действует и в проверках. */
async function ensureAppRole(admin: pg.Pool): Promise<void> {
  await admin.query(`do $$ begin create role ${APP_ROLE} login password '${APP_PASSWORD}';
    exception when duplicate_object or unique_violation then null; end $$`);
  await grantApp(admin, APP_ROLE);
}

export interface Reply {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  headers?: Record<string, unknown>;
}

/** Запросы от имени сотрудников по логину: вход настоящий, ключи запоминаются. */
export class Api {
  readonly prefix = `t${randomBytes(3).toString('hex')}`;
  private tokens = new Map<string, string>();
  readonly app: FastifyInstance;
  constructor(app: FastifyInstance) {
    this.app = app;
  }

  login = (name: string) => `${this.prefix}.${name}`;

  async raw(method: string, path: string, body?: unknown, token?: string): Promise<Reply> {
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const res = await this.app.inject({ method: method as 'GET', url: path, headers, payload: body as object });
    const json = String(res.headers['content-type'] ?? '').includes('json');
    return { status: res.statusCode, body: res.body ? (json ? res.json() : res.body) : null, headers: res.headers };
  }

  async signIn(name: string, password = PASSWORD): Promise<Reply> {
    const res = await this.raw('POST', '/auth/login', { login: this.login(name), password, client: 'web' });
    if (res.status === 200) this.tokens.set(name, res.body.token);
    return res;
  }

  async call(name: string, method: string, path: string, body?: unknown): Promise<Reply> {
    if (!this.tokens.has(name)) await this.signIn(name);
    return this.raw(method, path, body, this.tokens.get(name));
  }

  /** Выдать сотруднику логин, войти с временным паролем и сменить его на обычный проверочный. */
  async enroll(by: string, personId: string | undefined, name: string): Promise<void> {
    const temp = 'temporary-pass-1';
    const set = await this.call(by, 'PUT', `/people/${personId}/credentials`, { login: this.login(name), temporaryPassword: temp });
    if (set.status !== 204) throw new Error(`Логин не выдан: ${set.status} ${JSON.stringify(set.body)}`);
    await this.signIn(name, temp);
    const changed = await this.call(name, 'POST', '/auth/password', { currentPassword: temp, newPassword: PASSWORD });
    if (changed.status !== 204) throw new Error(`Пароль не сменён: ${changed.status}`);
  }
}

export interface TestDb {
  admin: pg.Pool;
  /** Подключение учёткой программы — для фоновых проверок. */
  appPool: pg.Pool;
  api: Api;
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
  const app = buildApp({ pool: appPool, rateLimits: { perMinute: 0, loginPerMinute: 0 } });
  await app.ready();
  const close = async () => {
    await app.close();
    await appPool.end();
    await admin.end();
  };
  return { admin, appPool, api: new Api(app), close };
}

/** Новая организация с администратором: вход «admin» с проверочным паролем. */
export async function seedOrg(t: TestDb, name: string, adminName = 'admin'): Promise<string> {
  const org = await t.admin.query<{ id: string }>(`insert into core.organizations (name) values ($1) returning id`, [name]);
  const orgId = org.rows[0]!.id;
  const person = await t.admin.query<{ id: string }>(
    `insert into core.people (org_id, name, roles) values ($1, 'Тест Админ', '{admin}') returning id`,
    [orgId],
  );
  await t.admin.query(
    `insert into auth.credentials (person_id, org_id, login, password_hash, must_change) values ($1, $2, $3, $4, false)`,
    [person.rows[0]!.id, orgId, t.api.login(adminName), await hashPassword(PASSWORD)],
  );
  return orgId;
}

/** Сколько строк таблицы core база прочла в этой транзакции: подряд и по указателям. */
export async function rowsRead(db: Queryable, table: string): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    `select seq_tup_read + coalesce(idx_tup_fetch, 0) as n from pg_stat_xact_user_tables where schemaname = 'core' and relname = $1`, [table]);
  return Number(rows[0]?.n ?? 0);
}
