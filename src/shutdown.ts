// Остановка ядра (обновление, перезапуск): начатое закончить, нового не брать. Docker ждёт 10 секунд и убивает, поэтому у остановки свой предел,
// меньше этого. Что в него не уложилось, база отменит целиком, и после запуска работа повторится.
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';

/** Столько ждём ответов на начатые запросы. Дальше закрываем соединения: среди них бывают пустые и те, где запрос так и не дошёл целиком. */
const ANSWER_MS = 4000;
/** Столько даём фоновым проверкам дойти до конца. Дальше они встанут между своими действиями: закрытая база новых не начнёт. */
const JOBS_MS = 2000;
/** Предел на всё. */
const FINISH_MS = 8000;

export interface Running {
  app: FastifyInstance;
  pool: pg.Pool | null;
  /** Больше не запускать фоновые проверки. Ответ — когда закончились начатые. */
  stopJobs: () => Promise<unknown>;
  /** Закончить начатый разбор сообщений жителей. */
  stopIncoming: () => Promise<unknown>;
}

export interface Limits { answerMs: number; jobsMs: number; finishMs: number }

async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout;
  const late = new Promise<void>((go) => { timer = setTimeout(go, ms); });
  await Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Ответ: null — всё закончено, иначе на чём остановка не уложилась в срок. */
export async function shutDown(r: Running, limits: Partial<Limits> = {}): Promise<string | null> {
  const { answerMs, jobsMs, finishMs } = { answerMs: ANSWER_MS, jobsMs: JOBS_MS, finishMs: FINISH_MS, ...limits };
  let at: string | null = 'запросы';
  const cut = setTimeout(() => r.app.server.closeAllConnections(), answerMs);
  const all = async () => {
    const jobs = r.stopJobs();
    await r.app.close();
    at = 'разбор сообщений жителей';
    await r.stopIncoming();
    at = 'фоновые проверки';
    await within(jobsMs, jobs);
    at = 'запросы к базе';
    await r.pool?.end();
    at = null;
  };
  await within(finishMs, all()).finally(() => clearTimeout(cut));
  return at;
}
