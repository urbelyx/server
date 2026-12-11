import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';

/** Применяет новые миграции по порядку, каждую в своей транзакции. Возвращает имена применённых. */
export async function migrate(pool: pg.Pool, dir = resolve('migrations')): Promise<string[]> {
  await pool.query(`create schema if not exists core`);
  await pool.query(
    `create table if not exists core.schema_migrations (name text primary key, applied_at timestamptz not null default now())`,
  );
  const { rows } = await pool.query<{ name: string }>('select name from core.schema_migrations');
  const done = new Set(rows.map((r) => r.name));
  const todo = readdirSync(dir).filter((f) => f.endsWith('.sql') && !done.has(f)).sort();
  for (const name of todo) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(readFileSync(resolve(dir, name), 'utf8'));
      await client.query('insert into core.schema_migrations (name) values ($1)', [name]);
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw new Error(`Миграция ${name} не применилась: ${(err as Error).message}`, { cause: err });
    } finally {
      client.release();
    }
  }
  return todo;
}
