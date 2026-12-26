// Опасность в отчёте отключённого сотрудника и вокруг решения по нему (третье ревью Codex, 24.12.2026). Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url, type Reply } from '../../../testing/db.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';
import { runReportSweep } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

usePhotosDir();
let k: Kit;
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Опасность в отчёте отключённого');
  s = new Scene(k.t);
  await s.build();
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

type Task = { id: string };
const GAS = 'Кран заменил. В подвале сильно пахнет газом';
const setActive = async (active: boolean) => {
  expect((await s.call('admin', 'PATCH', `/people/${s.world.w1}`, { active, reason: 'приказ' })).status).toBe(200);
  if (active) await k.t.api.enroll('admin', s.world.w1, 'w1');
};
const offAndOn = async () => {
  await setActive(false);
  await setActive(true);
};
const started = async () => (await s.call('w1', 'POST', `/tasks/${(await s.assigned()).id}/start`)).body;
/** Неполный отчёт, автора отключили и включили; ждёт ответственного. */
const orphan = async (text = 'Заменил кран') => {
  const task = await started();
  const body = s.input(task, { text, photoIds: [randomUUID()] });
  expect((await s.send('w1', task.id, body)).body.state).toBe('uploading');
  await offAndOn();
  await runReportSweep(k.t.appPool);
  expect((await s.call('chief', 'GET', `/task-reports/${body.id}`)).body).toMatchObject({ state: 'awaiting_review', holdReason: 'author_off' });
  return { task: task as Task, id: body.id };
};
const live = async (t: Task) =>
  (await k.sql(`select s.id from core.signals s join core.tasks t on coalesce(t.emergency_group, t.id) = s.subject_id
    where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [t.id])).rows.length;
const named = async (t: Task) =>
  (await k.sql(`select action from audit.journal where object_type = 'task' and object_id = $1 and details ? 'hazard' order by created_at`, [t.id])).rows.map((r) => r.action);
const endDanger = async (t: Task) => {
  expect((await k.end(t.id)).status).toBe(200);
  await k.run();
  expect(await live(t)).toBe(0);
};

/** Запрос ждёт занятую заявку, в это время автора отключают. */
async function whileTurnedOff(taskId: string, request: () => Promise<Reply>): Promise<Reply> {
  const db = await k.t.admin.connect();
  let pending: Promise<Reply>;
  try {
    await db.query('begin');
    await db.query('select id from core.tasks where id = $1 for update', [taskId]);
    pending = request();
    const waits = async () => (await db.query('select exists(select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))) ok')).rows[0].ok;
    for (let i = 0; i < 200 && !(await waits()); i++) await new Promise((r) => setTimeout(r, 15));
    expect(await waits()).toBe(true);
    await setActive(false);
  } finally {
    await db.query('rollback');
    db.release();
  }
  const reply = await pending;
  await setActive(true);
  return reply;
}

describe.skipIf(!url)('слова отключённого сотрудника', () => {
  it('[3-C3] отчёт с опасностью: тревога одна, решить с закрытием нельзя до «Авария устранена»', async () => {
    const { task, id } = await orphan(GAS);
    await k.run();
    expect([await live(task), await named(task)]).toEqual([1, ['tasks.report_received']]);
    expect((await s.act('chief', id, 'accept', {})).body.code).toBe('emergency_active');
    expect(await live(task)).toBe(1);
    await endDanger(task);
    expect((await s.act('chief', id, 'accept', {})).body.state).toBe('accepted');
    expect((await s.task(task.id)).status).toBe('closed');
  });

  it('[3-C3] «Выполнено» и отчёт, сохранённые уже после отключения, поднимают тревогу', async () => {
    const button = await started();
    await whileTurnedOff(button.id, () => s.call('w1', 'POST', `/tasks/${button.id}/complete`, { note: GAS }));
    const phone = await started();
    await whileTurnedOff(phone.id, () => s.send('w1', phone.id, s.input(phone, { text: GAS })));
    await k.run();
    for (const t of [button, phone]) {
      expect((await s.task(t.id)).status).toBe('in_progress');
      expect((await s.call('chief', 'GET', `/tasks/${t.id}/reports`)).body.items).toMatchObject([{ state: 'awaiting_review', holdReason: 'author_off', text: GAS }]);
      expect([await live(t), await named(t)]).toEqual([1, ['tasks.report_received']]);
    }
  });

  it('[3-C3] «Сделал другое» с опасностью, пока отключали: тревога есть, заявка открыта', async () => {
    const task = await started();
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { address: { ...task.address, premise: '9' } });
    const body = s.input(task);
    const { contentStamp } = (await s.send('w1', task.id, body)).body;
    await whileTurnedOff(task.id, () => s.act('w1', body.id, 'confirm', { contentStamp, otherWork: 'Перекрыл стояк, пахнет газом' }));
    await k.run();
    expect([await live(task), await named(task)]).toEqual([1, ['tasks.report_other_work']]);
    expect((await s.task(task.id)).status).toBe('in_progress');
  });
});

describe.skipIf(!url)('решение по отчёту отключённого', () => {
  it('[3-C4] записка повторной проверки: опасность поднимает тревогу и после устранения прежней; «устранён» — нет', async () => {
    const { task, id } = await orphan(GAS);
    await k.run();
    await endDanger(task);
    expect((await s.act('chief', id, 'recheck', { assigneeId: s.world.w2, note: 'Жители говорят, снова пахнет газом' })).body.state).toBe('recheck');
    await k.run();
    expect([await live(task), await named(task)]).toEqual([1, ['tasks.report_received', 'tasks.report_recheck']]);
    expect(await s.task(task.id)).toMatchObject({ status: 'assigned', assigneeId: s.world.w2, hazard: 'gas' });
    const calm = await orphan();
    await s.act('chief', calm.id, 'recheck', { assigneeId: s.world.w2, note: 'Запах газа устранён, проверьте кран' });
    await k.run();
    expect([await live(calm.task), await named(calm.task)]).toEqual([0, []]);
  });

  it('[3-C4] причина отклонения с опасностью — тревога', async () => {
    const { task, id } = await orphan();
    expect((await s.act('chief', id, 'reject', { reason: 'Кран не виден, а жители жалуются: пахнет газом' })).body.state).toBe('rejected');
    await k.run();
    expect([await live(task), await named(task)]).toEqual([1, ['tasks.report_rejected']]);
  });

  it('[3-C4] заявка уже не в работе — проверку не назначить и тому, кто ею занимался', async () => {
    const { task, id } = await orphan();
    await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world.w2 });
    await s.call('disp', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Повтор другой заявки' });
    expect((await s.call('chief', 'GET', `/task-reports/${id}`)).body.allowed).not.toContain('recheck');
    expect(await s.act('chief', id, 'recheck', { assigneeId: s.world.w2, note: 'пахнет газом' })).toMatchObject({ status: 409, body: { code: 'bad_state' } });
    expect((await s.task(task.id)).status).toBe('cancelled');
  });
});
