// Проверки на настоящей базе. В CI база поднимается сервисом; локально нужен DATABASE_URL.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { record } from '../../modules/journal/index.ts';
import { migrate } from '../migrate.ts';
import { createPool, withOrg } from '../pool.ts';

const url = process.env.DATABASE_URL;
if (!url && process.env.CI) throw new Error('В CI нужен DATABASE_URL');
let pool: pg.Pool;
let orgA: string;
let orgB: string;

describe.skipIf(!url)('база: миграции и журнал', () => {
  beforeAll(async () => {
    pool = createPool(url!);
    await migrate(pool);
    await pool.query(`do $$ begin create role app_test nologin; exception when duplicate_object then null; end $$`);
    await pool.query('grant usage on schema core, audit to app_test; grant select, insert on all tables in schema audit to app_test');
    const q = `insert into core.organizations (name) values ($1) returning id`;
    orgA = (await pool.query(q, ['Тест А'])).rows[0].id;
    orgB = (await pool.query(q, ['Тест Б'])).rows[0].id;
  });
  afterAll(async () => pool?.end());

  const entry = (orgId: string) => ({
    orgId, actorId: null, action: 'org.created' as const, objectType: 'test', objectId: '1', details: {},
  });

  it('повторный запуск миграций ничего не применяет', async () => {
    expect(await migrate(pool)).toEqual([]);
  });

  it('журнал нельзя менять и удалять', async () => {
    await withOrg(pool, orgA, async (db) => {
      await db.query('set local role app_test');
      await record(db, entry(orgA));
    });
    await expect(pool.query('update audit.journal set action = $1', ['x.y'])).rejects.toThrow(/дозаписи/);
    await expect(pool.query('delete from audit.journal')).rejects.toThrow(/дозаписи/);
  });

  it('организация не видит и не пишет чужие записи', async () => {
    await withOrg(pool, orgB, async (db) => {
      await db.query('set local role app_test');
      const { rows } = await db.query('select org_id from audit.journal');
      expect(rows.every((r) => r.org_id === orgB)).toBe(true);
      await expect(record(db, entry(orgA))).rejects.toThrow(/row-level security/);
    });
  });
});
