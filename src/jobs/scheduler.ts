// Фоновые проверки ядра: подъём по срокам раз в минуту, ответ на передачу между службами раз в 30 секунд, уведомления раз в 5 секунд, чистка адресов входа
// и проверка привязок счетов жителей раз в час.
// Пока прошлый запуск проверки не кончился, новый не начинается. Поэтому долгое (отправка на телефоны) и срочное (сигналы) — разные проверки.
import type pg from 'pg';
import { runAuthCleanup } from '../modules/auth/index.ts';
import { runAccountJobs, runHouseChatJobs, runPhotoCleanup, runUnfinished } from '../modules/channel/index.ts';
import { runOutageChecks } from '../modules/outages/index.ts';
import { runPush, senderFromEnv } from '../modules/push/index.ts';
import { runSignals, sendSignals } from '../modules/signals/index.ts';
import { runDispatch, runEscalation, runHandovers, runReportSweep } from '../modules/tasks/index.ts';

type Job = { name: string; everyMs: number; run: (pool: pg.Pool) => Promise<unknown> };

export function startJobs(pool: pg.Pool, onError: (name: string, err: unknown) => void) {
  const sender = senderFromEnv();
  const log = { warn: (m: string) => process.stderr.write(`${m}\n`) };
  const jobs: Job[] = [
    { name: 'escalation', everyMs: 60_000, run: (p) => runEscalation(p) },
    { name: 'handovers', everyMs: 30_000, run: (p) => runHandovers(p) },
    // Предложение заявок исполнителям; без галочки taskOffers организации делать нечего.
    { name: 'dispatch', everyMs: 5_000, run: (p) => runDispatch(p) },
    { name: 'task-reports', everyMs: 60_000, run: (p) => runReportSweep(p) },
    // Сигналы идут и без уведомлений на телефон: их видно в панели и приложении. Отправка — отдельно, чтобы не держала сами сигналы.
    { name: 'signals', everyMs: 5_000, run: (p) => runSignals(p, null) },
    // Слова жителей, за ответом на которые бот не пришёл, и отметка «житель не завершил обращение» в заявке об опасности.
    { name: 'unfinished-talks', everyMs: 60_000, run: (p) => runUnfinished(p) },
    // Срок отключения прошёл или неизвестен — попросить ответственного уточнить.
    { name: 'outages', everyMs: 60_000, run: (p) => runOutageChecks(p) },
    { name: 'auth-cleanup', everyMs: 3_600_000, run: (p) => runAuthCleanup(p) },
    // Привязки счетов жителей и напоминания о поверке (напоминания — только при двух галочках организации).
    { name: 'resident-accounts', everyMs: 3_600_000, run: (p) => runAccountJobs(p) },
    // Домовые чаты: просроченные пачки помощника, разбор по правилам, удаление сообщений и старых тем.
    { name: 'house-chats', everyMs: 60_000, run: (p) => runHouseChatJobs(p) },
    { name: 'resident-photos', everyMs: 3_600_000, run: (p) => runPhotoCleanup(p) },
    ...(sender ? [
      { name: 'signals-push', everyMs: 2_000, run: (p: pg.Pool) => sendSignals(p, sender, log) },
      { name: 'push', everyMs: 5_000, run: (p: pg.Pool) => runPush(p, sender, log) },
    ] : []),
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
