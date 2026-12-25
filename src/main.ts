import { buildApp } from './app.ts';
import { readConfig } from './config.ts';
import { createPool } from './db/pool.ts';
import { whyFailed } from './http/failure.ts';
import { startJobs } from './jobs/scheduler.ts';
import { adoptAll } from './modules/tasks/index.ts';

const config = readConfig();
const pool = config.databaseUrl ? createPool(config.databaseUrl) : null;
const app = buildApp({
  version: config.version,
  pool,
  trustProxy: config.trustProxy,
  pingDb: pool ? async () => void (await pool.query('select 1')) : undefined,
});

// Идущие аварии — раньше первого запроса и первой проверки сигналов. Не вышло — перенос повторит сама проверка.
const notAdopted = () => void process.stderr.write('Перенос идущих аварий не удался, будет повторён\n');
if (pool) await adoptAll(pool, notAdopted).catch(notAdopted);

const stopJobs = pool
  ? startJobs(pool, (name, err) => process.stderr.write(`Фоновая проверка ${name} не удалась: ${whyFailed(err)}\n`))
  : () => {};

const shutdown = async () => {
  stopJobs();
  await app.close();
  await pool?.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ host: config.host, port: config.port });
process.stdout.write(`Ядро ${config.version} слушает порт ${config.port}\n`);
