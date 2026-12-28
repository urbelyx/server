// Повторную проверку диспетчер назначает, только когда решать некому (третье ревью Codex 24.12, решение U47). Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';
import { runReportSweep } from '../service/report-sweep.ts';

usePhotosDir();
let t: TestDb;
let s: Scene;
const reason = 'Приказ (проверка)';
const HOUR = 3600_000;

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Кто назначает повторную проверку');
  s = new Scene(t);
  await s.build();
  await s.person('hr', ['personnel'], []);
}, 60_000);
afterAll(async () => t?.close());

const setActive = async (who: 'w1' | 'chief' | 'master', active: boolean) => {
  expect((await s.call('admin', 'PATCH', `/people/${s.world[who]}`, { active, reason })).status).toBe(200);
  if (active) await t.api.enroll('admin', s.world[who], who);
};
const away = async (who: 'chief' | 'master', off: boolean) =>
  expect((await s.call('admin', 'PUT', `/people/${s.world[who]}/availability`, { availability: off ? 'offline' : 'available' })).status).toBe(200);
const standIn = async (kind: 'deputy' | 'acceptance') =>
  expect((await s.call('hr', 'POST', `/services/${s.world.s1}/stand-ins`, { personId: s.world.master, kind, reason })).status).toBe(201);

/** Отчёт автора, которого отключили и тут же включили: решает только человек. */
async function report(author: 'w1' | 'master' = 'w1', assignee: 'w1' | 'master' | null = null) {
  const task = await s.assigned();
  if (author !== 'w1') await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world[author] });
  await s.call(author, 'POST', `/tasks/${task.id}/start`);
  const body = s.input(task, { photoIds: [randomUUID()] });
  expect((await s.send(author, task.id, body)).status).toBeLessThan(300);
  await setActive(author, false);
  await setActive(author, true);
  await runReportSweep(t.appPool);
  if (assignee) expect((await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world[assignee] })).status).toBe(200);
  expect((await s.call('disp', 'GET', `/task-reports/${body.id}`)).body).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off' });
  return { taskId: task.id as string, id: body.id };
}

/** Кнопка в карточке, в списке заявки и в общем списке — одно и то же. */
async function button({ taskId, id }: { taskId: string; id: string }): Promise<boolean> {
  const one = (await s.call('disp', 'GET', `/task-reports/${id}`)).body.allowed as string[];
  for (const path of [`/tasks/${taskId}/reports`, '/task-reports']) {
    const { items } = (await s.call('disp', 'GET', path)).body as { items: { id: string; allowed: string[] }[] };
    expect(items.find((r) => r.id === id)?.allowed, path).toEqual(one);
  }
  for (const action of ['accept', 'reject']) expect(one).not.toContain(action);
  return one.includes('recheck');
}
const assign = (id: string) => s.act('disp', id, 'recheck', { assigneeId: s.world.w2 });
const refused = async (r: { taskId: string; id: string }) => {
  expect(await button(r)).toBe(false);
  expect((await assign(r.id)).status).toBe(403);
  expect((await s.task(r.taskId)).assigneeId).not.toBe(s.world.w2);
};
const allowed = async (r: { taskId: string; id: string }) => {
  expect(await button(r)).toBe(true);
  expect((await s.act('disp', r.id, 'accept', {})).status).toBe(403);
  expect(await assign(r.id)).toMatchObject({ status: 200, body: { state: 'recheck' } });
  expect(await s.task(r.taskId)).toMatchObject({ status: 'assigned', assigneeId: s.world.w2 });
};

/** Начальник на месте и на связи, поручений мастеру нет. */
const asUsual = async () => {
  await t.admin.query(`update core.delegations set ended_at = now(), ended_by = $1, end_reason = 'проверка' where person_id = $2 and ended_at is null`, [s.world.w2, s.world.master]);
  await t.admin.query('delete from core.absences where person_id = $1', [s.world.chief]);
  await t.admin.query('update core.people set active = true where id = $1', [s.world.chief]);
  for (const who of ['chief', 'master'] as const) await away(who, false);
};

describe.skipIf(!url)('повторная проверка: когда можно диспетчеру', () => {
  beforeEach(asUsual);

  it('[3-C1] начальник на месте — нет, 403', async () => refused(await report()));

  it('[3-C2] начальник «не на связи», в отпуске или отключён, замены нет — можно', async () => {
    const offline = await report();
    await away('chief', true);
    await allowed(offline);
    await away('chief', false);

    const vacation = await report();
    await refused(vacation);
    const period = { startsAt: new Date(Date.now() - HOUR).toISOString(), endsAt: new Date(Date.now() + HOUR).toISOString() };
    expect((await s.call('admin', 'POST', '/absences', { personId: s.world.chief, kind: 'vacation', ...period })).status).toBe(201);
    await allowed(vacation);
    await t.admin.query('delete from core.absences where person_id = $1', [s.world.chief]);

    const off = await report();
    await setActive('chief', false);
    await allowed(off);
    await setActive('chief', true);
  });

  it.each(['deputy', 'acceptance'] as const)('[3-C1] начальника нет, есть замена (%s) — нет; замена тоже не на связи — можно', async (kind) => {
    await standIn(kind);
    const r = await report();
    await away('chief', true);
    expect((await s.call('master', 'GET', `/task-reports/${r.id}`)).body.allowed).toEqual(expect.arrayContaining(['accept', 'recheck']));
    await refused(r);
    await away('master', true);
    await allowed(r);
  });
});

describe.skipIf(!url)('повторная проверка: свою работу не решают, решают на момент нажатия', () => {
  beforeEach(asUsual);

  it('[3-C2] из принимающих доступен только исполнитель этой заявки: свою работу он не решает — можно', async () => {
    await standIn('deputy');
    await away('chief', true);
    const r = await report('w1', 'master');
    expect((await s.act('master', r.id, 'accept', {})).status).toBe(403);
    await allowed(r);
  });

  it('[3-C2] из принимающих доступен только автор отчёта — можно; вернулся начальник — нет', async () => {
    await standIn('acceptance');
    await away('chief', true);
    await allowed(await report('master', 'w1'));
    const r = await report('master', 'w1');
    await away('chief', false);
    await refused(r);
  });

  it('[3-C1] кнопка уже видна, а начальник вернулся до нажатия — нет', async () => {
    await away('chief', true);
    const r = await report();
    expect(await button(r)).toBe(true);
    await away('chief', false);
    await refused(r);
    expect((await s.act('chief', r.id, 'recheck', { assigneeId: s.world.w2 })).body.state).toBe('recheck');
  });
});
