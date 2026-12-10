import { readConfig } from '../config.ts';
import { createPool } from './pool.ts';
import { migrate } from './migrate.ts';

const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  const applied = await migrate(pool);
  process.stdout.write(`Применено миграций: ${applied.length}\n`);
} finally {
  await pool.end();
}
