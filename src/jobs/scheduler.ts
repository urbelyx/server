// Фоновые проверки ядра: подъём по срокам раз в минуту, уведомления раз в 10 секунд, чистка адресов входа раз в час.
// Пока прошлый запуск проверки не кончился, новый не начинается.
import type pg from 'pg';
import { runAuthCleanup } from '../modules/auth/index.ts';
import { runPush, senderFromEnv } from '../modules/push/index.ts';
import { runEscalation } from '../modules/tasks/index.ts';

type Job = { name: string; everyMs: number; run: (pool: pg.Pool) => Promise<unknown> };

export function startJobs(pool: pg.Pool, onError: (name: string, err: unknown) => void) {
  const sender = senderFromEnv();
  const log = { warn: (m: string) => process.stderr.write(`${m}\n`) };
  const jobs: Job[] = [
    { name: 'escalation', everyMs: 60_000, run: (p) => runEscalation(p) },
    { name: 'auth-cleanup', everyMs: 3_600_000, run: (p) => runAuthCleanup(p) },
    ...(sender ? [{ name: 'push', everyMs: 10_000, run: (p: pg.Pool) => runPush(p, sender, log) }] : []),
  ];
  process.stdout.write(sender ? 'Уведомления на телефон включены\n' : 'Уведомления на телефон выключены\n');
  const busy = new Set<string>();
  const timers = jobs.map((job) =>
    setInterval(() => {
      if (busy.has(job.name)) return;
      busy.add(job.name);
      job
        .run(pool)
        .catch((err) => onError(job.name, err))
        .finally(() => busy.delete(job.name));
    }, job.everyMs),
  );
  return () => timers.forEach(clearInterval);
}
