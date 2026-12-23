// Работника отключили: предложения, начатая работа, отчёты с телефона и история. Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';
import { seedOrg, setupDb, type TestDb } from '../../../testing/db.ts';
import { runReportSweep } from '../service/report-sweep.ts';

usePhotosDir();
let t: TestDb;
let s: Scene;
const k = new Kit(['w1', 'w2', 'w3']);
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест отключения: отчёты');
  s = new Scene(t);
  await s.build();
  await k.start('Тест отключения: предложения');
  for (const n of k.names) await k.shift(n, -1, 9);
}, 60_000);
afterAll(async () => {
  await t?.close();
  await k.t?.close();
});

const setActive = async (active: boolean) => {
  expect((await s.call('admin', 'PATCH', `/people/${s.world.w1}`, { active, reason: 'приказ' })).status).toBe(200);
  if (active) await t.api.enroll('admin', s.world.w1, 'w1');
};

describe.skipIf(!url)('предложения отключённому', () => {
  it('отзываются, заявка предлагается следующему; ответ и отзыв остаются в истории; включили снова — прежнее не оживает', async () => {
    const x = await k.task();
    const [first] = await k.pending(x.id);
    const before = await k.offerId(first!, x.id);
    const id = k.ids[first!]!;
    expect((await k.call('admin', 'PATCH', `/people/${id}`, { active: false, reason: 'приказ' })).status).toBe(200);
    expect((await k.accept(first!, x.id, before)).status).toBe(401);
    await k.run();
    const now = await k.pending(x.id);
    expect(now).toHaveLength(2);
    expect(now).not.toContain(first);
    expect((await k.offers(x.id)).filter((o) => o.personId === id)).toMatchObject([{ status: 'withdrawn' }]);
    expect(await k.get(x.id)).toMatchObject({ status: 'new', assigneeId: null });

    await k.call('admin', 'PATCH', `/people/${id}`, { active: true, reason: 'приказ' });
    await k.t.api.enroll('admin', id, first!);
    await k.run();
    expect((await k.accept(first!, x.id, before)).body.code).toBe('offer_closed');
    expect(await k.pending(x.id)).toEqual(now);
  });
});

describe.skipIf(!url)('начатая работа и отчёт отключённого', () => {
  it('заявка и история целы; отчёт из телефона приходит после включения и входа, уже переданная заявка сама не закрывается', async () => {
    const task = await s.assigned();
    await s.call('w1', 'POST', `/tasks/${task.id}/start`);
    const history = await s.history(task.id);
    const body = s.input(task);
    await setActive(false);
    expect((await s.send('w1', task.id, body)).status).toBe(401);
    expect(await s.task(task.id)).toMatchObject({ status: 'in_progress', assigneeId: s.world.w1 });
    expect(await s.history(task.id)).toEqual(history);

    await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world.w2 });
    await setActive(true);
    expect((await s.send('w1', task.id, body)).body).toMatchObject({ state: 'awaiting_review', holdReason: 'reassigned', text: 'Заменил кран' });
    expect(await s.task(task.id)).toMatchObject({ assigneeId: s.world.w2 });
    expect((await s.task(task.id)).status).not.toBe('closed');
    expect((await s.history(task.id)).length).toBeGreaterThan(history.length);
  });

});

describe.skipIf(!url)('отчёт отключённого, который ещё не решён', () => {
  it('отчёт ждал его подтверждения — уходит ответственному, сам не проводится и не удваивается', async () => {
    const task = await s.assigned();
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { address: { ...task.address, premise: '7' } });
    const body = s.input(task);
    expect((await s.send('w1', task.id, body)).body.state).toBe('awaiting_worker');
    await runReportSweep(t.appPool);
    expect((await s.call('chief', 'GET', `/task-reports/${body.id}`)).body.state).toBe('awaiting_worker');
    await setActive(false);
    await runReportSweep(t.appPool);
    await runReportSweep(t.appPool);
    const r = (await s.call('chief', 'GET', `/task-reports/${body.id}`)).body;
    expect(r).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off', text: 'Заменил кран' });
    const moved = await t.admin.query(`select details from audit.journal where object_id = $1 and action = 'tasks.report_held' and details->>'reason' = 'author_off'`, [task.id]);
    expect(moved.rows.map((x) => x.details.authorOff)).toEqual([true]);
    expect((await s.task(task.id)).status).not.toBe('closed');
    await setActive(true);
    expect((await s.act('chief', body.id, 'accept')).body.state).toBe('accepted');
  });

  it('фото дошли не все — отчёт неполный и сразу у ответственного; последнее фото после включения его не сдаёт', async () => {
    const task = await s.assigned();
    const p = [randomUUID(), randomUUID()];
    const body = s.input(task, { photoIds: p });
    await s.send('w1', task.id, body);
    await s.photo('w1', body.id, p[0]!);
    await setActive(false);
    await runReportSweep(t.appPool);
    expect((await s.call('chief', 'GET', `/task-reports/${body.id}`)).body).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off', photosUploaded: 1, photosExpected: 2 });
    await setActive(true);
    expect((await s.photo('w1', body.id, p[1]!)).body).toMatchObject({ state: 'awaiting_review', photosUploaded: 2 });
    expect((await s.task(task.id)).status).toBe('assigned');
  });
});
