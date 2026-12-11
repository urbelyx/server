import type { Pool } from 'pg';
import { readConfig } from '../config.ts';
import { grantApp } from './grants.ts';
import { createPool } from './pool.ts';
import { migrate } from './migrate.ts';

// Запускается учёткой владельца таблиц. APP_DB_ROLE — учётка программы: ей заново выдаются права.
const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const appRole = process.env.APP_DB_ROLE;

/**
 * Функции входа (security definer) выполняются от владельца таблиц и до входа ищут сотрудника
 * без номера организации. Таблица сотрудников под строгим правилом строк (force), поэтому владелец
 * должен обходить правило строк: суперпользователь или учётка с bypassrls. Иначе вход молча не работает.
 */
async function checkOwner(db: Pool): Promise<void> {
  const { rows } = await db.query<{ ok: boolean }>(
    `select rolsuper or rolbypassrls as ok from pg_roles where rolname = current_user`,
  );
  if (!rows[0]?.ok) throw new Error('Учётке миграций нужен bypassrls (или суперпользователь): без этого вход не работает');
}
const pool = createPool(databaseUrl);
try {
  await checkOwner(pool);
  const applied = await migrate(pool);
  process.stdout.write(`Применено миграций: ${applied.length}\n`);
  if (appRole) {
    await grantApp(pool, appRole);
    process.stdout.write('Права учётки программы выданы\n');
  }
} finally {
  await pool.end();
}
