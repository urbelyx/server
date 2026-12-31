// Порядок и пределы остановки ядра, без базы.
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { untilStopped } from '../jobs/scheduler.ts';
import { shutDown } from '../shutdown.ts';

const never = () => new Promise<never>(() => undefined);
const pool = (log: string[]) => ({ end: async () => void log.push('база') }) as never;

it('сначала запросы, потом разбор сообщений и фоновые проверки, база последней', async () => {
  const log: string[] = [];
  const app = Fastify().addHook('onClose', async () => void log.push('запросы'));
  const running = { app, pool: pool(log), stopJobs: async () => void log.push('проверки'), stopIncoming: async () => void log.push('разбор') };
  expect(await shutDown(running)).toBeNull();
  expect(log).toEqual(['проверки', 'запросы', 'разбор', 'база']);
});

it('долгая фоновая проверка остановку не держит; зависло другое — ответ говорит что', async () => {
  const log: string[] = [];
  const limits = { answerMs: 10, jobsMs: 20, finishMs: 100 };
  expect(await shutDown({ app: Fastify(), pool: pool(log), stopJobs: never, stopIncoming: async () => undefined }, limits)).toBeNull();
  expect(log).toEqual(['база']);
  expect(await shutDown({ app: Fastify(), pool: pool(log), stopJobs: never, stopIncoming: never }, limits)).toBe('разбор сообщений жителей');
});

it('ядро останавливается: начатое уведомление доходит, следующее не начинается', async () => {
  let stopped = false;
  const sent: string[] = [];
  const sender = untilStopped({ send: async (m) => { stopped = true; sent.push(m.token); return { ok: true }; } }, () => stopped);
  const push = (token: string) => sender.send({ token, data: {}, highPriority: true, ttlSeconds: 1 });
  expect(await push('первый')).toEqual({ ok: true });
  await expect(push('второй')).rejects.toThrow('останавливается');
  expect(sent).toEqual(['первый']);
});
