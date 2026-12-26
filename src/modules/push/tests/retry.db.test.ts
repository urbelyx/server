// Firebase или интернет недоступны: разовое уведомление сотруднику уходит потом, а не теряется, и второй раз не приходит.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runPushFor, type Sender, type SendResult } from '../index.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

const DOWN = () => { throw new TypeError('fetch failed'); };
const OK = (): SendResult => ({ ok: true });
/** Как отвечает Firebase телефону этого человека. */
let answer: (who: string) => SendResult = OK;
let tried: string[] = [];
let got: string[] = [];
const sender: Sender = {
  send: async (m) => {
    const line = `${m.token.split('-')[0]}:${m.data.type}`;
    tried.push(line);
    const r = answer(m.token.split('-')[0]!);
    if (r.ok) got.push(line);
    return r;
  },
};
/** Проход фоновой проверки через столько секунд от начала случая; что дошло до телефонов. */
let from = 0;
const run = async (sec: number) => {
  tried = [];
  got = [];
  await runPushFor(t.appPool, orgId, sender, { warn: () => undefined }, new Date(from + sec * 1000));
  return got.sort();
};

async function person(name: string, roles: string[], memberships: object[]) {
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', ids[name], name);
  await call(name, 'PUT', '/me/device', { provider: 'fcm', token: `${name}-token-aaaaaaaaaaaaaaaaaaaaaaa` });
}
const task = async () => (await call('disp', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Повторная, 1' } })).body.id as string;
const assign = async (id: string, who = 'worker') => expect((await call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: ids[who] })).status).toBe(200);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест повтор уведомлений');
  ids.svc = (await call('admin', 'POST', '/services', { title: 'ЖЭУ повтор', deliveryMode: 'manual' })).body.id;
  await person('worker', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  await person('second', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  await person('chief', ['chief'], [{ serviceId: ids.svc, position: 'chief' }]);
  await person('master', ['chief'], [{ serviceId: ids.svc, position: 'chief' }]);
  await person('disp', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'retry', title: 'Течь крана', dueMinutes: 120, serviceId: ids.svc })).body.id;
});
beforeEach(async () => {
  if (!url) return;
  answer = OK;
  from = Date.now();
  await run(0);
  from = Date.now();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('уведомление не ушло из-за сбоя связи', () => {
  it('нет интернета пять минут: уходит, как только связь вернулась, и один раз', async () => {
    await assign(await task());
    answer = DOWN;
    for (const sec of [1, 6, 20, 60, 150, 290]) expect(await run(sec)).toEqual([]);
    answer = OK;
    expect((await run(420)).filter((x) => x.startsWith('worker'))).toEqual(['worker:assigned']);
    expect(await run(600)).toEqual([]);
  });

  it('одному ушло, другому нет: второй получает позже, первому второй раз не приходит', async () => {
    await task();
    answer = (who) => (who === 'master' ? { ok: false, status: 503, code: 'UNAVAILABLE', wait: 10 } : { ok: true });
    expect(await run(1)).toEqual(['chief:unassigned']);
    answer = OK;
    expect(await run(5)).toEqual([]); // Google просит не повторять раньше чем через 10 секунд
    expect(await run(15)).toEqual(['master:unassigned']);
    expect(await run(30)).toEqual([]);
  });

  it('пока связи не было, заявку передали другому: уведомление получает только он', async () => {
    const id = await task();
    await assign(id);
    answer = DOWN;
    await run(1);
    await assign(id, 'second');
    answer = OK;
    expect((await run(60)).filter((x) => x.endsWith(':assigned'))).toEqual(['second:assigned']);
  });

  it('через полчаса старое событие уже не шлётся', async () => {
    await assign(await task());
    answer = DOWN;
    await run(1);
    answer = OK;
    expect(await run(31 * 60)).toEqual([]);
  });

  it('вопрос «Это вы?» живёт две минуты: просроченный не шлётся', async () => {
    const asked = (sec: number) => t.admin.query(
      `insert into audit.journal (org_id, action, object_type, object_id, details, created_at)
       values ($1, 'auth.login_requested', 'person', $2, '{}', now() - make_interval(secs => $3))`, [orgId, ids.worker, sec]);
    await asked(180);
    expect(await run(1)).toEqual([]);
    await asked(60);
    answer = DOWN;
    await run(2);
    answer = OK;
    expect(await run(20)).toEqual(['worker:login_request']);
  });
});

describe.skipIf(!url)('сбой связи на одном уведомлении и остальные', () => {
  it('отказ, который повтором не исправить, не повторяется', async () => {
    await task();
    answer = () => ({ ok: false, status: 400, code: 'INVALID_ARGUMENT' });
    expect(await run(1)).toEqual([]);
    answer = OK;
    expect(await run(200)).toEqual([]);
  });

  it('связи нет: проход не ждёт по 10 секунд на каждом уведомлении, а потом уходят все', async () => {
    for (let i = 0; i < 4; i++) await task();
    answer = DOWN;
    await run(1);
    expect(tried).toHaveLength(1);
    await run(6);
    expect(tried).toHaveLength(1);
    answer = OK;
    await run(30);
    expect(got.filter((x) => x === 'master:unassigned')).toHaveLength(4);
    expect(got.filter((x) => x === 'chief:unassigned')).toHaveLength(4);
  });

  it('телефон, на котором связь рвётся каждый раз, не держит остальных', async () => {
    for (let i = 0; i < 3; i++) await assign(await task());
    answer = (who) => (who === 'worker' ? DOWN() : { ok: true });
    for (let sec = 1; sec < 60; sec += 5) expect(await run(sec)).toEqual([]);
    await task();
    await task();
    expect(await run(200)).toEqual(['chief:unassigned', 'chief:unassigned', 'master:unassigned', 'master:unassigned']);
  });
});
