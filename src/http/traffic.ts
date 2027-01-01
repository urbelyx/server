// Сколько запросов прошло и как быстро: раз в пять минут одна строка в журнал ядра, отдельной строкой — только медленный запрос.
// В строках вид запроса (GET /tasks/:taskId), время и номер запроса. Ни адреса страницы с номерами, ни человека, ни содержимого.
import { randomUUID } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { waitedForWork } from './long-poll.ts';

export const REPORT_MS = 5 * 60_000;
const SLOW_MS = 3000;
/** Отдельных строк за один отчёт: при отказе базы медленным или отклонённым был бы каждый запрос, и журнал забылся бы ими. */
const LINES = 30;
/** Времён в памяти на одну группу. Больше — остаётся случайная выборка: доли 95 и 99 из 100 она не искажает. */
const SAMPLES = 20_000;

type Who = 'people' | 'programs';
interface Group { total: number; failed: number; times: number[]; timed: number }
const empty = (): Group => ({ total: 0, failed: 0, times: [], timed: 0 });

/** Время, в которое уложились p из 100 запросов. */
export function within(times: number[], p: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((sorted.length * p) / 100) - 1)] ?? 0;
}

export interface Disk { usedPercent: number; freeGb: number }

/** Заполненность диска, как её считает df. Папка не та или недоступна — null. */
export async function diskOf(path: string): Promise<Disk | null> {
  const s = await statfs(path).catch(() => null);
  if (!s || !s.blocks) return null;
  const used = s.blocks - s.bfree;
  return { usedPercent: Math.ceil((used * 100) / (used + s.bavail)), freeGb: Math.round((s.bavail * s.bsize) / 1024 ** 3) };
}

export const DISK_WARN_PERCENT = 85;

export class Traffic {
  private groups = { people: empty(), programs: empty() };
  private refused = 0;
  private lines = 0;

  add(who: Who, status: number, ms: number | null): void {
    const g = this.groups[who];
    g.total++;
    if (status >= 500) g.failed++;
    if (status === 429) this.refused++;
    if (ms === null) return;
    g.timed++;
    if (g.times.length < SAMPLES) g.times.push(ms);
    else {
      const at = Math.floor(Math.random() * g.timed);
      if (at < SAMPLES) g.times[at] = ms;
    }
  }

  /** Отдельная строка, пока их немного; сколько не вошло, скажет отчёт. */
  line(text: string): void {
    if (this.lines++ < LINES) process.stderr.write(`${text}\n`);
  }

  /** Отчёт за прошедшее время; счёт начинается заново. */
  report(minutes: number, disk: Disk | null): string {
    const one = (name: string, g: Group) =>
      `${name} ${g.total}, ошибок ${g.failed}${g.times.length ? `, 95 из 100 за ${Math.round(within(g.times, 95))} мс, 99 из 100 за ${Math.round(within(g.times, 99))} мс` : ''}`;
    const skipped = this.lines - LINES;
    const text = [
      `Запросы за ${minutes} мин: ${one('люди', this.groups.people)}`, one('программы', this.groups.programs),
      ...(this.refused ? [`отказов по частоте ${this.refused}`] : []),
      ...(skipped > 0 ? [`строк не показано ${skipped}`] : []),
      disk ? `диск занят на ${disk.usedPercent} %, свободно ${disk.freeGb} ГБ${disk.usedPercent >= DISK_WARN_PERCENT ? '. ВНИМАНИЕ: место кончается' : ''}` : 'диск: нет данных',
    ].join('; ');
    this.groups = { people: empty(), programs: empty() };
    this.refused = 0;
    this.lines = 0;
    return text;
  }
}

const ID = /^[A-Za-z0-9-]{8,64}$/;

/** Номер запроса: пришёл от своей программы — тот же, иначе новый. Чужой текст в журнал не попадёт: только буквы, цифры и дефис. */
export function requestIdOf(req: IncomingMessage): string {
  const sent = req.headers['x-request-id'];
  return typeof sent === 'string' && ID.test(sent) ? sent : randomUUID();
}

/** Вид запроса без номеров записей. */
export const kindOf = (r: FastifyRequest): string => `${r.method} ${r.routeOptions.url ?? 'неизвестный адрес'}`;

/** У сотрудника есть вход (sessionId), у программы — ключ подключения. Без входа — считаем человеком. */
const whoOf = (r: FastifyRequest): Who => (r.principal && !r.principal.sessionId ? 'programs' : 'people');

export function addTraffic(app: FastifyInstance, traffic: Traffic): void {
  app.addHook('onRequest', async (request, reply) => void reply.header('x-request-id', request.id));
  app.addHook('onResponse', async (request, reply) => {
    if (request.routeOptions.config.operationId === 'getHealth') return;
    const ms = reply.elapsedTime;
    // Долгий опрос ждёт работы нарочно: его время ничего не говорит о скорости.
    const waited = waitedForWork(request);
    traffic.add(whoOf(request), reply.statusCode, waited ? null : ms);
    if (!waited && ms >= SLOW_MS) traffic.line(`Медленно: ${kindOf(request)} — ${Math.round(ms)} мс, ответ ${reply.statusCode} (${request.id})`);
  });
}

/** Отчёт по часам. Ответ — остановка. */
export function startReports(traffic: Traffic, diskPath: string, write = (s: string) => void process.stdout.write(`${s}\n`), everyMs = REPORT_MS): () => void {
  const timer = setInterval(() => void diskOf(diskPath).then((disk) => write(traffic.report(everyMs / 60_000, disk))), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
