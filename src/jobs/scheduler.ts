// Фоновые проверки ядра: подъём по срокам раз в минуту, ответ на передачу между службами раз в 30 секунд, уведомления раз в 5 секунд, чистка адресов входа
// и проверка привязок счетов жителей раз в час.
// Пока прошлый запуск проверки не кончился, новый не начинается. Поэтому долгое (отправка на телефоны) и срочное (сигналы) — разные проверки.
import type pg from 'pg';
import { runAuthCleanup } from '../modules/auth/index.ts';
import { runAccountJobs, runAiWarnings, runHouseChatJobs, runIncoming, runIncomingCleanup, runPhotoCleanup, runUnfinished } from '../modules/channel/index.ts';
import { runOutageChecks } from '../modules/outages/index.ts';
import { runPush, senderFromEnv, type Sender } from '../modules/push/index.ts';
import { runSignals, sendSignals } from '../modules/signals/index.ts';
import { runDispatch, runEscalation, runHandovers, runReportSweep, runWaits } from '../modules/tasks/index.ts';

export type Job = { name: string; everyMs: number; run: (pool: pg.Pool) => Promise<unknown> };

/** Дольше ни одна проверка не идёт: запросы к базе и отправка на телефоны ограничены по времени. Значит, она зависла. */
const HUNG_MS = 10 * 60_000;

/** Пока прошлый запуск не кончился, новый не начинается. Зависший не ждём: без сигналов и разбора сообщений система жить не может. */
export function oneAtATime(job: Job, pool: pg.Pool, onError: (name: string, err: unknown) => void, hungMs = HUNG_MS) {
  let going: { since: number } | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const start = () => {
    if (going && Date.now() - going.since < hungMs) return;
    if (going) onError(job.name, new Error('зависла, запущена заново'));
    const mine = (going = { since: Date.now() });
    last = job
      .run(pool)
      .catch((err) => onError(job.name, err))
      .finally(() => {
        if (going === mine) going = null;
      });
  };
  /** Когда закончится начатый запуск. */
  return Object.assign(start, { finished: () => last });
}

/** Ядро останавливается: уведомление, которое уже уходит, дойдёт и будет отмечено; следующее не начинаем — его пошлёт следующий запуск. */
export const untilStopped = (sender: Sender, stopped: () => boolean): Sender => ({
  send: async (m) => {
    if (stopped()) throw new Error('ядро останавливается, отправит после запуска');
    return sender.send(m);
  },
});

/** Ответ — остановка: новых запусков нет, а её конец — конец начатых. */
export function startJobs(pool: pg.Pool, onError: (name: string, err: unknown) => void): () => Promise<unknown> {
  let stopped = false;
  const real = senderFromEnv();
  const sender = real && untilStopped(real, () => stopped);
  const log = { warn: (m: string) => process.stderr.write(`${m}\n`) };
  const jobs: Job[] = [
    { name: 'escalation', everyMs: 60_000, run: (p) => runEscalation(p) },
    // Отложенные заявки: утром дня возврата ожидание кончается само.
    { name: 'task-waits', everyMs: 60_000, run: (p) => runWaits(p) },
    { name: 'handovers', everyMs: 30_000, run: (p) => runHandovers(p) },
    // Предложение заявок исполнителям; без галочки taskOffers организации делать нечего.
    { name: 'dispatch', everyMs: 5_000, run: (p) => runDispatch(p) },
    { name: 'task-reports', everyMs: 60_000, run: (p) => runReportSweep(p) },
    // Сигналы идут и без уведомлений на телефон: их видно в панели и приложении. Отправка — отдельно, чтобы не держала сами сигналы.
    { name: 'signals', everyMs: 5_000, run: (p) => runSignals(p, null) },
    // Записанные сообщения жителей: повторы после неудач и то, что прервала остановка ядра.
    { name: 'incoming', everyMs: 2_000, run: (p) => runIncoming(p) },
    { name: 'incoming-cleanup', everyMs: 3_600_000, run: (p) => runIncomingCleanup(p) },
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
      // Лимит ИИ кончается или кончился — администратору.
      { name: 'ai-warnings', everyMs: 300_000, run: (p: pg.Pool) => runAiWarnings(p, sender, log) },
    ] : []),
  ];
  process.stdout.write(sender ? 'Уведомления на телефон включены\n' : 'Уведомления на телефон выключены\n');
  const started = jobs.map((job) => {
    const start = oneAtATime(job, pool, onError);
    return { timer: setInterval(start, job.everyMs), finished: start.finished };
  });
  return () => {
    stopped = true;
    for (const s of started) clearInterval(s.timer);
    return Promise.all(started.map((s) => s.finished()));
  };
}
