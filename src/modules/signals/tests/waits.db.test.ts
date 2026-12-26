// Ожидание не меняет вызовы (решение владельца 26.12): сколько раз и когда зовут о заявке, такое же, как без него.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { runEscalation, runWaits } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
const STEP = 15;
const DAYS = 3;
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yekaterinburg' }).format(new Date(Date.now() + n * 86_400_000));

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест вызовы и ожидание');
  for (const [name, role] of [['worker', 'worker'], ['master', 'master'], ['chief', 'chief']] as const) await k.person(name, [role], role);
  await k.person('duty', ['dispatcher']);
  // Дежурная смена на все дни проверки.
  await k.shift('duty', -60, DAYS * 24 * 60 + 600);
}, 60_000);
afterAll(async () => k?.close());

async function late(): Promise<string> {
  const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Дверь', address: { text: 'ул. Выдуманная, 9' } })).body;
  await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
  await k.sql(`update core.tasks set due_at = now() + interval '5 minutes' where id = $1`, [id]);
  return id;
}

/** Действие сотрудника в середине прогона: журнал пишет настоящее время, а здесь часы свои. */
const said = (taskId: string, action: string, min: number) => k.sql(
  `insert into audit.journal (org_id, actor_id, action, object_type, object_id, created_at) values ($1, $2, $3, 'task', $4, now() + make_interval(mins => $5))`,
  [k.orgId, k.ids.worker, action, taskId, min]);

/** Все вызовы по каждой заявке: минута, кому, о чём. */
async function calls(tasks: Record<string, string>, at: (min: number) => Promise<void>): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = Object.fromEntries(Object.keys(tasks).map((n) => [n, []]));
  const start = Date.now();
  for (let min = 0; min < DAYS * 24 * 60; min += STEP) {
    await at(min);
    const now = new Date(start + min * 60_000);
    await runWaits(k.t.appPool, now);
    await runEscalation(k.t.appPool, now);
    await k.run(min);
    for (const s of k.sent) for (const [n, id] of Object.entries(tasks)) if (s.data.taskId === id) out[n]!.push(`${min} ${s.who} ${s.data.signalKind}`);
  }
  return Object.fromEntries(Object.entries(out).map(([n, l]) => [n, l.sort()]));
}

const accept = async (taskId: string) => {
  for (const s of (await k.sql(`select id from core.signals where task_id = $1 and ended_at is null`, [taskId])).rows) await k.call('chief', 'POST', `/signals/${s.id}/accept`, {});
};

describe.skipIf(!url)('вызовы по отложенной заявке', () => {
  it('никто не принял: те же вызовы в те же минуты — и пока ждёт, и после дня возврата', async () => {
    const t = { plain: await late(), waiting: await late() };
    expect((await k.call('worker', 'POST', `/tasks/${t.waiting}/wait`, { reason: 'material', until: day(2) })).status).toBe(200);
    const got = await calls(t, async () => undefined);
    expect(got.plain!.length).toBeGreaterThan(20);
    expect(got.waiting).toEqual(got.plain);
    expect((await k.sql('select end_reason from core.task_waits where task_id = $1', [t.waiting])).rows).toEqual([{ end_reason: 'expired' }]);
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = any($1)`, [Object.values(t)]);
  }, 180_000);

  it('сигнал принят, потом отложили: контроль зовёт так же, а обычная запись о ходе его откладывает', async () => {
    const t = { plain: await late(), waiting: await late(), noted: await late() };
    const got = await calls(t, async (min) => {
      if (min === 60) for (const id of Object.values(t)) await accept(id);
      if (min === 75) {
        await said(t.waiting, 'tasks.wait', min);
        await said(t.waiting, 'tasks.wait_ended', min + 600);
        await said(t.noted, 'tasks.note', min);
      }
    });
    expect(got.plain!.length).toBeGreaterThan(3);
    expect(got.waiting).toEqual(got.plain);
    expect(got.noted).not.toEqual(got.plain);
  }, 180_000);

  it('в тексте вызова видно, чего ждёт заявка', async () => {
    const id = await late();
    await k.call('worker', 'POST', `/tasks/${id}/wait`, { reason: 'material', until: day(3), note: 'насос' });
    await k.run(30);
    const bodies = k.sent.filter((s) => s.data.taskId === id).map((s) => s.data.body);
    const [, m, d] = day(3).split('-');
    expect(new Set(bodies)).toEqual(new Set([`Двери · ждёт материал до ${d}.${m}`]));
  });
});
