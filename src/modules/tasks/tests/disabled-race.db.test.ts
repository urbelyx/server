// Работника отключили в тот момент, когда его запрос уже обрабатывается (второе ревью Codex 23.12). Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type Reply, type TestDb } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';
import { lockDispatch } from '../repo/dispatch.ts';
import { runReportSweep } from '../service/report-sweep.ts';

usePhotosDir();
let t: TestDb;
let s: Scene;
const k = new Kit(['w1', 'w2', 'w3']);
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Отключение на ходу: отчёты');
  s = new Scene(t);
  await s.build();
  await k.start('Отключение на ходу: предложения');
  for (const n of k.names) await k.shift(n, -1, 9);
}, 60_000);
afterAll(async () => {
  await t?.close();
  await k.t?.close();
});

// Одна неудачная проверка не должна оставить сотрудников отключёнными для следующих.
afterEach(async () => {
  if (!url) return;
  const off = await t.admin.query('select id from core.people where id = any($1) and not active', [[s.world.w1, s.world.chief]]);
  for (const { id } of off.rows) await setActive(true, id, id === s.world.w1 ? 'w1' : 'chief');
});

const setActive = async (active: boolean, person = s.world.w1, name = 'w1') => {
  expect((await s.call('admin', 'PATCH', `/people/${person}`, { active, reason: 'приказ' })).status).toBe(200);
  if (active) await t.api.enroll('admin', person, name);
};

/** Держим заявку, дожидаемся, пока запрос встанет в очередь за ней, выполняем `during` и отпускаем. */
async function whileWaiting(on: TestDb, taskId: string, request: () => Promise<Reply>, during: () => Promise<unknown>): Promise<Reply> {
  const db = await on.admin.connect();
  let pending: Promise<Reply>;
  try {
    await db.query('begin');
    await db.query('select id from core.tasks where id = $1 for update', [taskId]);
    pending = request();
    const waits = async () =>
      (await db.query('select exists(select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))) ok')).rows[0].ok;
    for (let i = 0; i < 200 && !(await waits()); i++) await new Promise((r) => setTimeout(r, 15));
    expect(await waits()).toBe(true);
    await during();
  } finally {
    await db.query('rollback');
    db.release();
  }
  return pending;
}

const offAndOn = async () => {
  await setActive(false);
  await setActive(true);
};
const journal = async (taskId: string, action: string) =>
  (await t.admin.query('select details from audit.journal where object_id = $1 and action = $2 order by created_at', [taskId, action])).rows.map((r) => r.details);
const started = async () => {
  const task = await s.assigned();
  await s.call('w1', 'POST', `/tasks/${task.id}/start`);
  return task;
};

describe.skipIf(!url)('предложение и отключение', () => {
  it('отключили и включили между проходами — старое предложение закрыто, заявку берут остальные', async () => {
    const x = await k.task();
    const [w] = await k.pending(x.id);
    const old = await k.offerId(w!, x.id);
    const id = k.ids[w!]!;
    for (const active of [false, true]) expect((await k.call('admin', 'PATCH', `/people/${id}`, { active, reason: 'приказ' })).status).toBe(200);
    expect((await k.offers(x.id)).filter((o) => o.personId === id)).toMatchObject([{ status: 'withdrawn' }]);
    await k.t.api.enroll('admin', id, w!);
    expect(await k.accept(w!, x.id, old)).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
    await k.run();
    expect(await k.accept(w!, x.id, old)).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
    const now = await k.pending(x.id);
    expect(now.length).toBeGreaterThan(0);
    expect(await k.get(x.id)).toMatchObject({ status: 'new', assigneeId: null });
  });

  it('«Беру» ждало заявку, пока сотрудника отключали, — заявка ему не досталась', async () => {
    const x = await k.task();
    const [w] = await k.pending(x.id);
    const old = await k.offerId(w!, x.id);
    const off = () => k.call('admin', 'PATCH', `/people/${k.ids[w!]}`, { active: false, reason: 'приказ' });
    const answer = await whileWaiting(k.t, x.id, () => k.accept(w!, x.id, old), off);
    expect([401, 409]).toContain(answer.status);
    expect(await k.get(x.id)).toMatchObject({ status: 'new', assigneeId: null });
  }, 15_000);
});

describe.skipIf(!url)('запрос ждал заявку, а сотрудника отключили', () => {
  it('отчёт сохранён, работа не сдана; в журнале время отправки и отключения', async () => {
    const task = await started();
    const body = s.input(task);
    const sent = await whileWaiting(t, task.id, () => s.send('w1', task.id, body), () => setActive(false));
    expect(sent.body).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off' });
    await runReportSweep(t.appPool);
    expect((await s.task(task.id)).status).toBe('in_progress');
    const [held] = await journal(task.id, 'tasks.report_held');
    expect(held).toMatchObject({ reason: 'author_off', authorOff: true, sentAt: body.sentAt, photosReceived: 0, photosExpected: 0 });
    expect(Date.parse(held.authorOffAt)).toBeGreaterThan(Date.parse(body.sentAt));
    expect((await s.call('w1', 'GET', '/me')).status).toBe(401);
  }, 15_000);

  it('отключили и сразу включили, пока отчёт ждал, — всё равно решает ответственный', async () => {
    const task = await started();
    const body = s.input(task);
    expect((await whileWaiting(t, task.id, () => s.send('w1', task.id, body), offAndOn)).body.state).toBe('awaiting_review');
    expect((await s.task(task.id)).status).toBe('in_progress');
  }, 15_000);

  it('отключение началось раньше отчёта, закончилось позже, и человека уже включили — решает ответственный', async () => {
    const task = await started();
    const body = s.input(task);
    const gate = await t.admin.connect();
    await gate.query('begin');
    await lockDispatch(gate, (await t.admin.query('select org_id from core.people where id = $1', [s.world.w1])).rows[0].org_id);
    const off = setActive(false);
    const queued = async () => (await gate.query(`select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`)).rowCount;
    for (let i = 0; i < 200 && !(await queued()); i++) await new Promise((r) => setTimeout(r, 15));
    expect(await queued()).toBeTruthy();
    const sent = await whileWaiting(t, task.id, () => s.send('w1', task.id, body), async () => {
      await gate.query('rollback');
      gate.release();
      await off;
      await setActive(true);
    });
    expect(sent.body).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off' });
  }, 15_000);
});

describe.skipIf(!url)('кнопка ждала заявку, а сотрудника отключили', () => {
  it('«Начать» не проходит: заявка остаётся назначенной', async () => {
    const task = await s.assigned();
    const answer = await whileWaiting(t, task.id, () => s.call('w1', 'POST', `/tasks/${task.id}/start`), () => setActive(false));
    expect(answer.status).toBe(401);
    expect((await s.task(task.id)).status).toBe('assigned');
  }, 15_000);

  it('«Выполнено» сохраняется отчётом у ответственного, а не сдачей', async () => {
    const task = await started();
    await whileWaiting(t, task.id, () => s.call('w1', 'POST', `/tasks/${task.id}/complete`, { note: 'Сделал' }), () => setActive(false));
    expect((await s.task(task.id)).status).toBe('in_progress');
    const [r] = (await s.call('chief', 'GET', `/tasks/${task.id}/reports`)).body.items;
    expect(r).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off', text: 'Сделал' });
  }, 15_000);
});

describe.skipIf(!url)('решение и отключение одновременно', () => {
  it('решение начальника, которого отключили, не проходит', async () => {
    const task = await started();
    const id = s.input(task).id;
    await whileWaiting(t, task.id, () => s.send('w1', task.id, { ...s.input(task), id }), offAndOn);
    const answer = await whileWaiting(t, task.id, () => s.act('chief', id, 'accept', {}), () => setActive(false, s.world.chief, 'chief'));
    expect(answer.status).toBe(401);
    expect((await s.task(task.id)).status).toBe('in_progress');
  }, 15_000);

  it('отключение и отчёты одновременно не блокируют друг друга и ничего не сдают после отключения', async () => {
    const tasks = [];
    for (let i = 0; i < 6; i++) tasks.push(await started());
    const sent = tasks.map((x) => s.send('w1', x.id, s.input(x)));
    const [off, ...answers] = await Promise.all([s.call('admin', 'PATCH', `/people/${s.world.w1}`, { active: false, reason: 'приказ' }), ...sent]);
    expect(off!.status).toBe(200);
    for (const [i, a] of answers.entries()) {
      expect([201, 401]).toContain(a.status);
      const done = (await s.task(tasks[i]!.id)).status === 'done';
      expect(done).toBe(a.body.state === 'submitted');
    }
  }, 20_000);
});

/** Неполный отчёт: ждали два фото, дошло одно, потом работника отключили и включили. */
const incomplete = async () => {
  const task = await started();
  const photoIds = [randomUUID(), randomUUID()];
  const body = s.input(task, { photoIds });
  await s.send('w1', task.id, body);
  await s.photo('w1', body.id, photoIds[0]!);
  await offAndOn();
  await runReportSweep(t.appPool);
  return { task, id: body.id };
};

describe.skipIf(!url)('решение по отчёту отключённого', () => {
  it('неполный: видно «1 из 2»; принимает начальник, диспетчер — нет; в журнале решение и число фото', async () => {
    const { task, id } = await incomplete();
    const seen = (await s.call('chief', 'GET', `/task-reports/${id}`)).body;
    expect(seen).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off', photosExpected: 2, photosUploaded: 1 });
    expect(seen.authorOffAt).toBeTruthy();
    expect(seen.allowed).toEqual(expect.arrayContaining(['accept', 'reject', 'recheck']));
    const byDispatcher = (await s.call('disp', 'GET', `/task-reports/${id}`)).body.allowed;
    for (const action of ['recheck', 'accept', 'reject']) expect(byDispatcher).not.toContain(action);
    expect((await s.act('disp', id, 'accept', {})).status).toBe(403);
    expect((await s.act('disp', id, 'reject', { reason: 'Нет' })).status).toBe(403);
    expect((await s.act('chief', id, 'accept', {})).body.state).toBe('accepted');
    expect((await s.task(task.id)).status).toBe('closed');
    expect(await journal(task.id, 'tasks.report_accepted')).toMatchObject([{ as: 'chief', photosReceived: 1, photosExpected: 2 }]);
  });

  it('отклонить: заявка остаётся открытой, отчёт и причина сохранены', async () => {
    const { task, id } = await incomplete();
    expect((await s.act('chief', id, 'reject', { reason: 'Не видно крана' })).body).toMatchObject({ state: 'rejected', decisionNote: 'Не видно крана' });
    expect((await s.task(task.id)).status).toBe('in_progress');
  });

  it('повторная проверка: начальник назначает другого, отчёт остаётся, заявка открыта у нового; второй раз решить нельзя', async () => {
    const { task, id } = await incomplete();
    expect((await s.act('chief', id, 'recheck', { assigneeId: s.world.w1 })).body.code).toBe('own_work');
    expect((await s.act('w2', id, 'recheck', { assigneeId: s.world.w2 })).status).toBeGreaterThanOrEqual(403);
    expect((await s.act('chief', id, 'recheck', { assigneeId: s.world.w2, note: 'Посмотреть кран' })).body).toMatchObject({ state: 'recheck', decisionNote: 'Посмотреть кран' });
    expect(await s.task(task.id)).toMatchObject({ status: 'assigned', assigneeId: s.world.w2 });
    expect(await journal(task.id, 'tasks.report_recheck')).toMatchObject([{ assigneeId: s.world.w2, photosReceived: 1, photosExpected: 2 }]);
    expect((await s.act('chief', id, 'accept', {})).status).toBe(409);
    expect((await s.call('chief', 'GET', `/task-reports/${id}`)).body.text).toBe('Заменил кран');
    await s.call('w2', 'POST', `/tasks/${task.id}/start`);
    expect((await s.send('w2', task.id, s.input(task))).body.state).toBe('submitted');
  });

  it('повторная проверка — только по отчёту отключённого', async () => {
    const task = await started();
    await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world.w2 });
    const body = s.input(task);
    expect((await s.send('w1', task.id, body)).body).toMatchObject({ state: 'awaiting_review', authorOffAt: null });
    expect((await s.act('chief', body.id, 'recheck', { assigneeId: s.world.w2 })).body.code).toBe('author_working');
  });
});
