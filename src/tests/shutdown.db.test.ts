// Остановка ядра при обновлении, на настоящей базе и настоящим процессом: быстро, сама, без потерь и повторов.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../modules/auth/index.ts';
import { botKit, type BotKit } from '../modules/signals/tests/bot-kit.ts';
import { url } from '../testing/db.ts';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
/** Docker убивает через десять секунд; у остановки свой предел — восемь. */
const DOCKER_MS = 10_000;

let b: BotKit;
let helper: string;
const running = new Set<ChildProcess>();

/** Ядро отдельным процессом. */
async function core(port: number, env: Record<string, string> = {}) {
  const p = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', MAIN], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), DATABASE_URL: b.k.t.appPool.options.connectionString, RATE_LIMIT_CONNECTOR_PER_MINUTE: '0', ...env },
  });
  running.add(p);
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  while (!out.includes('слушает порт')) {
    if (p.exitCode !== null) throw new Error(`ядро не запустилось: ${out}`);
    await sleep(20);
  }
  const ask = (path: string, key: string, body?: object) => fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
  });
  /** Как docker stop: просьба остановиться и время до конца процесса. SIGKILL — ядро убито посреди начатого. */
  const stop = async (signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') => {
    const from = Date.now();
    p.kill(signal);
    const [code] = p.exitCode === null ? await once(p, 'exit') : [p.exitCode];
    running.delete(p);
    return { code, ms: Date.now() - from, out };
  };
  return { ask, stop };
}

beforeAll(async () => {
  if (!url) return;
  b = await botKit('Тест остановки');
  helper = (await issueAgentKey(b.k.t.appPool, b.k.orgId, 'помощник', 'assistant')).token;
});
afterEach(() => { for (const p of running) p.kill('SIGKILL'); running.clear(); });
afterAll(async () => b?.k.close());

describe.skipIf(!url)('остановка ядра', () => {
  it('бот и помощник ждут работы: ядро не ждёт конца их ожидания, а отвечает им сразу', async () => {
    const c = await core(4101);
    const waits = ['/channel/outbox', '/ai/requests', '/ai/house-batches'].map((path) => c.ask(`${path}?wait=25`, path === '/channel/outbox' ? b.bot : helper));
    await sleep(1000);
    const { code, ms } = await c.stop();
    for (const r of await Promise.all(waits)) expect([r.status, await r.json()]).toEqual([200, { items: [] }]);
    expect(code).toBe(0);
    expect(ms).toBeLessThan(DOCKER_MS);
  }, 30_000);

  it('соединение без запроса и запрос, который не дошёл до конца, остановку не держат', async () => {
    const c = await core(4102);
    const silent = connect(4102, '127.0.0.1').on('error', () => undefined);
    const half = connect(4102, '127.0.0.1').on('error', () => undefined);
    half.write(`POST /channel/events HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${b.bot}\r\ncontent-type: application/json\r\ncontent-length: 500\r\n\r\n{`);
    await sleep(300);
    const { code, ms } = await c.stop();
    expect(code).toBe(0);
    expect(ms).toBeLessThan(DOCKER_MS);
    silent.destroy();
    half.destroy();
  }, 30_000);

  it('база держит начатое дольше срока: ядро останавливается само и говорит, на чём', async () => {
    const c = await core(4103);
    const lock = await b.k.t.admin.connect();
    await lock.query('begin; lock table channel.events in access exclusive mode');
    const said = c.ask('/channel/events', b.bot, message('chat-lock', 'e-lock')).catch(() => null);
    await sleep(500);
    const { code, ms, out } = await c.stop();
    await lock.query('rollback');
    lock.release();
    await said;
    expect(code).toBe(1);
    expect(ms).toBeLessThan(DOCKER_MS);
    expect(out).toContain('Ядро остановлено, не закончив');
  }, 30_000);
});

const message = (chat: string, eventId: string) => ({
  eventId, channel: 'max', kind: 'message', chat: { id: chat, kind: 'dialog' }, sender: { id: chat, name: 'Тест Житель' },
  sentAt: new Date().toISOString(), text: 'Сильно пахнет газом в подъезде, ул. Выдуманная, 15',
});

describe.skipIf(!url)('обновление под нагрузкой', () => {
  it.each([
    ['останавливают', 'SIGTERM', 4104, 'soft'], ['убивают', 'SIGKILL', 4106, 'hard'],
  ] as const)('жители пишут, ядро %s: каждое сообщение разобрано один раз, заявок по одной, ответы не повторяются', async (_, signal, port, name) => {
    const chats = Array.from({ length: 60 }, (_, i) => `chat-${name}-${i}`);
    let now = await core(port);
    const given: string[] = [];
    let work = true;
    /** Как бот: повторяет, пока ядро не примет. */
    const insist = async <T>(call: () => Promise<Response>, read: (r: Response) => Promise<T>): Promise<T> => {
      for (;;) {
        const r = await call().then(async (x) => (x.ok ? { got: await read(x) } : null), () => null);
        if (r) return r.got;
        await sleep(100);
      }
    };
    const bot = (async () => {
      while (work) {
        const { items } = await insist(() => now.ask('/channel/outbox?wait=1', b.bot), (r) => r.json() as Promise<{ items: { id: string }[] }>);
        for (const m of items) {
          given.push(m.id);
          await insist(() => now.ask(`/channel/outbox/${m.id}/result`, b.bot, { ok: true }).then((r) => (r.status === 404 ? new Response() : r)), async () => null);
        }
      }
    })();
    const said = chats.map(async (chat, i) => {
      await sleep(i * 15);
      await insist(() => now.ask('/channel/events', b.bot, message(chat, `e-${chat}`)), async () => null);
    });
    await sleep(450);
    const { code, ms } = await now.stop(signal);
    expect(code).toBe(signal === 'SIGTERM' ? 0 : null);
    expect(ms).toBeLessThan(DOCKER_MS);
    now = await core(port + 1);
    await Promise.all(said);
    const states = async () => (await b.k.sql(`select state, count(*)::int as n from channel.events where org_id = $1 and event_id like $2 group by state`, [b.k.orgId, `e-chat-${name}-%`])).rows;
    /** Ответы, не дошедшие до бота. Выданное за миг до гибели ядра оно выдаст снова через две минуты: столько проверка не ждёт. */
    const left = async () => (await b.k.sql(`select count(*)::int as n from channel.outbox where org_id = $1 and chat_id like $2 and sent_at is null`, [b.k.orgId, `chat-${name}-%`])).rows[0].n;
    for (const until = Date.now() + 30_000; Date.now() < until && ((await states()).some((s) => s.state !== 'done') || (signal === 'SIGTERM' && (await left()) > 0));) await sleep(200);
    work = false;
    await bot;
    expect(await states()).toEqual([{ state: 'done', n: chats.length }]);
    if (signal === 'SIGTERM') expect(await left()).toBe(0);
    const { rows } = await b.k.sql(
      `select chat_id, count(*)::int as n from channel.task_links where org_id = $1 and chat_id like $2 group by chat_id`, [b.k.orgId, `chat-${name}-%`]);
    expect(rows.filter((x) => x.n !== 1)).toEqual([]);
    expect(rows).toHaveLength(chats.length);
    expect(new Set(given).size).toBe(given.length);
    expect((await now.stop()).code).toBe(0);
  }, 60_000);
});
