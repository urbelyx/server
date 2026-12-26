// Отложенная заявка (решение владельца 26.12): «просрочено» и «не взяли» молчат до дня возврата, просрочка видна, остальное зовёт как обычно.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { runPushFor, type Sender } from '../../push/index.ts';
import { runEscalation, runWaits } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
const STEP = 15;
const DAY = 24 * 60;
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yekaterinburg' }).format(new Date(Date.now() + n * 86_400_000));
/** Через сколько минут наступит 8 утра дня возврата. */
const morning = (n: number) => Math.round((Date.parse(`${day(n)}T08:00:00+05:00`) - Date.now()) / 60_000);

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест вызовы и ожидание');
  for (const [name, role] of [['worker', 'worker'], ['master', 'master'], ['chief', 'chief']] as const) await k.person(name, [role], role);
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 4 * DAY + 600);
}, 60_000);
afterAll(async () => k?.close());

async function given(due = '5 minutes', status = 'assigned'): Promise<string> {
  const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Дверь', address: { text: 'ул. Выдуманная, 9' } })).body;
  await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
  await k.sql(`update core.tasks set due_at = now() + $2::interval, status = $3 where id = $1`, [id, due, status]);
  return id;
}
const hold = async (id: string, n = 2, who = 'worker') => expect((await k.call(who, 'POST', `/tasks/${id}/wait`, { reason: 'material', until: day(n) })).status).toBe(200);
const finish = (ids: string[]) => k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = any($1)`, [ids]);

/** Начало и день возврата смотрим часто, пустую середину — раз в час: иначе на общей базе проверка идёт минуты. */
const next = (min: number) => min + (min < 180 || min >= morning(2) - 90 ? STEP : 60);

/** Одна минута работы ядра: ожидания, подъём по срокам, сигналы. Часы здесь свои, а база ставит настоящее время — переводим его. */
async function minute(min: number): Promise<void> {
  const now = new Date(Date.now() + min * 60_000);
  const { rows } = await k.sql('select id from core.task_waits where org_id = $1 and ended_at is null', [k.orgId]);
  await runWaits(k.t.appPool, now);
  await k.sql(`update core.task_waits set ended_at = $2 where id = any($1) and end_reason = 'expired'`, [rows.map((r) => r.id), now]);
  await runEscalation(k.t.appPool, now);
  await k.run(min);
}

/** Все вызовы по каждой заявке: минута, кому, о чём. */
async function calls(tasks: Record<string, string>, to: number, at: (min: number) => Promise<void> = async () => undefined): Promise<Record<string, [number, string][]>> {
  const out: Record<string, [number, string][]> = Object.fromEntries(Object.keys(tasks).map((n) => [n, []]));
  for (let min = 0; min < to; min = next(min)) {
    await at(min);
    await minute(min);
    for (const s of k.sent) for (const [n, id] of Object.entries(tasks)) if (s.data.taskId === id) out[n]!.push([min, `${s.who} ${s.data.signalKind}`]);
  }
  return out;
}
const accept = async (taskId: string) => {
  for (const s of (await k.sql(`select id from core.signals where task_id = $1 and ended_at is null`, [taskId])).rows) await k.call('chief', 'POST', `/signals/${s.id}/accept`, {});
};
const open = async (taskId: string) => (await k.sql(
  `select kind from core.signals where task_id = $1 and ended_at is null order by kind`, [taskId])).rows.map((r) => r.kind);

describe.skipIf(!url)('вызовы по отложенной заявке', () => {
  it('просроченная молчит до дня возврата, потом обычный порядок с первой ступени и без залпа', async () => {
    const t = { plain: await given(), waiting: await given(), accepted: await given() };
    await hold(t.waiting);
    const got = await calls(t, morning(2) + 5 * 60, async (min) => {
      if (min !== 60) return;
      await accept(t.accepted);
      await hold(t.accepted);
    });
    const back = morning(2);
    expect(got.plain!.filter(([m]) => m < back).length).toBeGreaterThan(5);
    const after = (n: string) => got[n]!.filter(([m]) => m >= 60);
    for (const n of ['waiting', 'accepted']) {
      expect(after(n).filter(([m]) => m < back + 30)).toEqual([]);
      const first = after(n)[0]![0];
      expect(first).toBeLessThanOrEqual(back + 30 + 2 * STEP);
      // Одна минута — один вызов первой ступени: сколько у обычной заявки в её первую минуту, столько и здесь.
      expect(after(n).filter(([m]) => m === first).map(([, x]) => x)).toEqual(got.plain!.filter(([m]) => m === got.plain![0]![0]).map(([, x]) => x));
    }
    await finish(Object.values(t));
  }, 240_000);

  it('«не взяли» тоже молчит; сняли раньше — сразу не зовёт, а не взялись — обычный порядок', async () => {
    const t = { plain: await given('3 days'), waiting: await given('3 days') };
    await hold(t.waiting);
    await k.sql(`update core.tasks set created_at = now() - interval '25 minutes' where id = any($1)`, [Object.values(t)]);
    const got = await calls(t, 180, async (min) => {
      if (min !== 90) return;
      expect((await k.call('chief', 'DELETE', `/tasks/${t.waiting}/wait`)).status).toBe(200);
      await k.sql(`update core.task_waits set ended_at = now() + interval '90 minutes' where task_id = $1`, [t.waiting]);
    });
    expect(got.plain![0]![1]).toMatch(/not_taken$/);
    expect(got.waiting![0]![0]).toBe(120);
    expect(got.waiting![0]![1]).toBe(got.plain![0]![1]);
    await finish(Object.values(t));
  }, 120_000);
});

describe.skipIf(!url)('отложенная заявка: что остаётся', () => {
  it('просрочка — в списке, счётчиках и сводке директору', async () => {
    await k.person('boss', ['director']);
    const id = await given('0 minutes');
    await k.run(1);
    expect(await open(id)).toEqual(['overdue']);
    await hold(id);
    await k.run(1);
    expect(await open(id)).toEqual([]);
    expect((await k.sql(`select end_reason, accepted_by from core.signals where task_id = $1`, [id])).rows).toEqual([{ end_reason: 'cause_gone', accepted_by: null }]);
    expect((await k.call('boss', 'GET', '/signals/digest')).body.overdue.map((x: { taskId: string }) => x.taskId)).toContain(id);
    await finish([id]);
  });

  it('опасность зовёт сразу и кончает ожидание; отключённый исполнитель — тоже зовём', async () => {
    const [gas, orphan] = [await given('3 days'), await given('3 days')];
    await hold(gas);
    await k.person('gone', ['worker'], 'worker');
    await k.call('chief', 'POST', `/tasks/${orphan}/assign`, { assigneeId: k.ids.gone });
    await hold(orphan, 2, 'gone');
    await k.sql('update core.people set active = false where id = $1', [k.ids.gone]);
    await k.call('worker', 'POST', `/tasks/${gas}/notes`, { text: 'Сильно пахнет газом' });
    expect((await k.run(1)).some((x) => x.endsWith(':emergency'))).toBe(true);
    expect((await k.task(gas)).wait).toBeNull();
    expect(await open(orphan)).toEqual(['needs_manual']);
    expect((await k.task(orphan)).wait).not.toBeNull();
    await finish([gas, orphan]);
  });

  it('отметка осталась, а день давно прошёл — снова зовём', async () => {
    const id = await given('0 minutes');
    await hold(id);
    await k.sql(`update core.task_waits set until = current_date - 3 where task_id = $1`, [id]);
    await k.run(1);
    expect(await open(id)).toEqual(['overdue']);
    await finish([id]);
  });

  it('день возврата, а исполнитель болеет — сообщаем руководителям службы', async () => {
    const id = await given('3 days', 'in_progress');
    await hold(id);
    await k.absent('worker');
    const got: string[] = [];
    const sender: Sender = { send: async (m) => { got.push(`${m.token.split('-token-')[0]!.split('.')[1]!}:${m.data.type}:${m.data.taskId}`); return { ok: true }; } };
    const push = () => runPushFor(k.t.appPool, k.orgId, sender, { warn: () => undefined });
    await push();
    got.length = 0;
    await runWaits(k.t.appPool, new Date(Date.now() + morning(2) * 60_000 + 60_000));
    await push();
    expect(got.filter((x) => x.endsWith(id)).sort()).toEqual([`chief:wait_over_away:${id}`, `master:wait_over_away:${id}`]);
    await k.back('worker');
  });
});
