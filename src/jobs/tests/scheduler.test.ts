// Фоновая проверка не накладывается сама на себя и не встаёт навсегда из-за одного зависшего запуска.
import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import { oneAtATime } from '../scheduler.ts';

const pool = {} as pg.Pool;

it('[5-25] пока прошлый запуск идёт, нового нет; завис — запускается снова, и поздний конец прежнего новому не мешает', async () => {
  const ends: (() => void)[] = [];
  const run = vi.fn(() => new Promise<void>((resolve) => void ends.push(resolve)));
  const onError = vi.fn();
  const tick = oneAtATime({ name: 'проверка', everyMs: 1, run }, pool, onError, 50);
  tick();
  tick();
  expect(run).toHaveBeenCalledTimes(1);
  await new Promise((r) => setTimeout(r, 70));
  tick();
  expect(run).toHaveBeenCalledTimes(2);
  expect(onError).toHaveBeenCalledTimes(1);
  ends[0]!();
  await new Promise((r) => setTimeout(r, 5));
  tick();
  expect(run).toHaveBeenCalledTimes(2);
  ends[1]!();
  await new Promise((r) => setTimeout(r, 5));
  tick();
  expect(run).toHaveBeenCalledTimes(3);
});
