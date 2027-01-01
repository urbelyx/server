// Firebase молчит: один долгий ответ, а не сто подряд, подключение к базе на это время свободно, остальные уходят первым же удачным проходом.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { Sender } from '../../push/index.ts';
import { deliver } from '../service/deliver.ts';
import { Kit } from './kit.ts';

let k: Kit;
const PEOPLE = ['duty', 'duty2', 'duty3'];
const quiet = { warn: () => undefined };
const at = (sec: number) => new Date(Date.now() + sec * 1000);

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест молчащий Firebase');
  for (const who of PEOPLE) await k.person(who, ['dispatcher']);
  for (const who of PEOPLE) await k.shift(who, -60, 600);
  await k.person('chief', ['chief'], 'chief');
}, 60_000);
afterAll(async () => k?.close());

/** Сколько подключений ядра занято в эту минуту. */
const busy = () => k.t.appPool.totalCount - k.t.appPool.idleCount;
const rows = async () => (await k.sql(
  `select attempts, outcome from core.signal_recipients where org_id = $1 and outcome is distinct from 'expired' order by attempts desc`, [k.orgId])).rows as { attempts: number; outcome: string | null }[];

describe.skipIf(!url)('Firebase молчит', () => {
  it('проход кончается на первом, база свободна, неопробованные попыток не тратят и уходят сразу', async () => {
    await k.phoneCall('Пахнет газом в подъезде', k.ids.wt!);
    k.broken = true;
    await k.run();
    const waiting = await rows();
    expect(waiting.length).toBeGreaterThan(1);
    expect(waiting.map((r) => r.attempts)).toEqual([1, ...waiting.slice(1).map(() => 0)]);

    let tried = 0;
    const silent: Sender = { send: async () => { tried++; expect(busy()).toBe(0); throw new Error('нет ответа'); } };
    expect(await deliver(k.t.appPool, k.orgId, silent, quiet, at(1))).toBe(0);
    expect(tried).toBe(1);

    const got: string[] = [];
    const works: Sender = { send: async (m) => { expect(busy()).toBe(0); got.push(m.token); return { ok: true }; } };
    await deliver(k.t.appPool, k.orgId, works, quiet, at(2));
    await deliver(k.t.appPool, k.orgId, works, quiet, at(60));
    await deliver(k.t.appPool, k.orgId, works, quiet, at(120));
    expect(got).toHaveLength(waiting.length);
    expect(new Set(got).size).toBe(waiting.length);
    expect((await rows()).every((r) => r.outcome === 'sent')).toBe(true);
  });

  it('сбой посреди прохода: уже ушедшее записано и второй раз не уходит', async () => {
    await k.phoneCall('Сильно пахнет газом, соседний дом', k.ids.wt!, (await k.home()).id);
    k.broken = true;
    await k.run();
    k.broken = false;
    const got: string[] = [];
    const breaks: Sender = { send: async (m) => { if (got.length === 1) return { ok: false, status: 400, code: 'x' }; got.push(m.token); return { ok: true }; } };
    await deliver(k.t.appPool, k.orgId, breaks, quiet, at(60));
    expect(got).toHaveLength(1);
    const later: string[] = [];
    await deliver(k.t.appPool, k.orgId, { send: async (m) => { later.push(m.token); return { ok: true }; } }, quiet, at(200));
    expect(later.length).toBeGreaterThan(0);
    expect(later).not.toContain(got[0]);
  });
});
