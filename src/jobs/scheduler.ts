// Фоновые проверки ядра. Каждая запускается раз в минуту; пока прошлый запуск не кончился, новый не начинается.
import type pg from 'pg';
import { runEscalation } from '../modules/tasks/index.ts';

type Job = { name: string; run: (pool: pg.Pool) => Promise<unknown> };

const JOBS: Job[] = [{ name: 'escalation', run: (pool) => runEscalation(pool) }];

export function startJobs(pool: pg.Pool, onError: (name: string, err: unknown) => void, everyMs = 60_000) {
  const busy = new Set<string>();
  const tick = () => {
    for (const job of JOBS) {
      if (busy.has(job.name)) continue;
      busy.add(job.name);
      job
        .run(pool)
        .catch((err) => onError(job.name, err))
        .finally(() => busy.delete(job.name));
    }
  };
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
}
