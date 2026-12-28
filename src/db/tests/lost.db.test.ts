// База разрывает связь посреди работы: ядро остаётся на ногах, а следующий запрос проходит. Раньше обрыв останавливал весь процесс.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { setupDb, url, type TestDb } from '../../testing/db.ts';
import { createPool, lostBase, withOrg } from '../pool.ts';

const ORG = '00000000-0000-4000-8000-000000000001';
let t: TestDb;
let pool: pg.Pool;
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  pool = createPool(url, { query_timeout: 2000, connectionTimeoutMillis: 2000 });
});
afterAll(async () => {
  await pool?.end();
  await t?.close();
});
const pid = async (db: pg.PoolClient) => (await db.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
const kill = (n: number) => t.admin.query('select pg_terminate_backend($1)', [n]);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!url)('связь с базой оборвалась', () => {
  it('[5-22] посреди запроса, между запросами одной работы и у свободного подключения', async () => {
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const during = withOrg(pool, ORG, async (db) => {
        const n = await pid(db);
        setTimeout(() => void kill(n), 100);
        await db.query('select pg_sleep(1)');
      });
      expect(lostBase(await during.catch((e: unknown) => e))).toBe(true);
      const between = withOrg(pool, ORG, async (db) => {
        await kill(await pid(db));
        await pause(200);
        await db.query('select 1');
      });
      expect(lostBase(await between.catch((e: unknown) => e))).toBe(true);
      const idle = await withOrg(pool, ORG, pid);
      await kill(idle);
      await pause(200);
      expect(await withOrg(pool, ORG, pid)).not.toBe(idle);
    } finally {
      log.mockRestore();
    }
  });

  it('[5-23] зависший запрос кончается ошибкой, и подключение после него не используется', async () => {
    const err = await withOrg(pool, ORG, (db) => db.query('select pg_sleep(30)')).catch((e: unknown) => e);
    expect(lostBase(err)).toBe(true);
    expect(await withOrg(pool, ORG, async () => 'дальше')).toBe('дальше');
  }, 15_000);

  it('ошибка самой работы обрывом не считается', async () => {
    expect(lostBase(await withOrg(pool, ORG, (db) => db.query('select 1/0')).catch((e: unknown) => e))).toBe(false);
  });
});
