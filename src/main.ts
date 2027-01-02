import { buildApp } from './app.ts';
import { readConfig } from './config.ts';
import { waitForFarServers } from './http/far.ts';
import { createServerPool } from './db/pool.ts';
import { whyFailed } from './http/failure.ts';
import { startJobs } from './jobs/scheduler.ts';
import { recoverIncoming, stopIncoming } from './modules/channel/index.ts';
import { adoptAll } from './modules/tasks/index.ts';
import { shutDown } from './shutdown.ts';
import { startReports, Traffic } from './http/traffic.ts';

waitForFarServers();
const config = readConfig();
const pool = config.databaseUrl ? createServerPool(config.databaseUrl) : null;
const traffic = new Traffic();
const app = buildApp({
  traffic,
  version: config.version,
  pool,
  trustProxy: config.trustProxy,
  pingDb: pool ? async () => void (await pool.query('select 1')) : undefined,
});

let stopJobs: () => Promise<unknown> = async () => undefined;
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  const from = Date.now();
  const unfinished = await shutDown({ app, pool, stopJobs: () => stopJobs(), stopIncoming }).catch((err: unknown) => `ошибка: ${whyFailed(err)}`);
  if (unfinished) process.stderr.write(`Ядро остановлено, не закончив: ${unfinished}. Недоделанное повторится после запуска\n`);
  else process.stdout.write(`Ядро остановлено за ${Date.now() - from} мс\n`);
  process.exit(unfinished ? 1 : 0);
};
// Раньше всего остального: в контейнере просьбу остановиться, которую никто не слушает, система просто выбрасывает.
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// Идущие аварии — раньше первого запроса и первой проверки сигналов. Не вышло — перенос повторит сама проверка.
const notAdopted = () => void process.stderr.write('Перенос идущих аварий не удался, будет повторён\n');
if (pool) await adoptAll(pool, notAdopted).catch(notAdopted);

// Сообщения жителей, разбор которых прервала остановка. Не вышло — их поднимет фоновая проверка, когда выйдет срок разбора.
if (pool && !stopping) await recoverIncoming(pool).catch((err: unknown) => void process.stderr.write(`Прерванный разбор сообщений не поднят: ${whyFailed(err)}\n`));

if (!stopping) {
  if (pool) stopJobs = startJobs(pool, (name, err) => process.stderr.write(`Фоновая проверка ${name} не удалась: ${whyFailed(err)}\n`));
  await app.listen({ host: config.host, port: config.port });
  startReports(traffic, process.env.PHOTOS_DIR || '/');
  process.stdout.write(`Ядро ${config.version} слушает порт ${config.port}\n`);
}
