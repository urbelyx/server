import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Scene } from '../../../testing/reports.ts';
import { runReportSweep } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Сигналы об отчётах');
  s = new Scene(k.t);
  await s.build();
  // Работника беспокоят только в его смену: со сменой проверка не зависит от часа запуска.
  await k.sql(
    `insert into core.duty_shifts (org_id, service_id, person_id, starts_at, ends_at) values ($1, $2, $3, now() - interval '1 hour', now() + interval '10 hours')`,
    [k.orgId, s.world.s1, s.world.w1]);
  for (const who of ['w1', 'w2', 'chief']) await k.call(who, 'PUT', '/me/device', { provider: 'fcm', token: `${k.t.api.prefix}.${who}-token-${'a'.repeat(20)}` });
  // Работника беспокоят только в его смену; без графика — с 9 до 18, и вечером проверка падала бы.
  await k.sql(`insert into core.duty_shifts (org_id, service_id, person_id, starts_at, ends_at)
    values ($1, $2, $3, now() - interval '1 hour', now() + interval '8 hours')`, [k.orgId, s.world.s1, s.world.w1]);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('сигналы об отчётах с телефона', () => {
  it('содержание изменилось — напоминание работнику открывает отчёт; подтвердил — сигнал закрыт', async () => {
    const task = await s.assigned();
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { address: { ...task.address, premise: '7' } });
    const body = s.input(task);
    const held = (await s.send('w1', task.id, body)).body;
    expect(held.state).toBe('awaiting_worker');
    expect(await k.run()).toContain('w1:report_confirm');
    expect(k.sent.find((m) => m.data.signalKind === 'report_confirm')!.data).toMatchObject({ screen: 'report', reportId: body.id });
    expect((await s.act('w1', body.id, 'confirm', { contentStamp: held.contentStamp })).body.state).toBe('submitted');
    expect(await k.signal('report_confirm', task.id)).toMatchObject({ end_reason: 'confirmed' });
  });

  it('заявку передали — отчёт у начальника; отмена заявки сигнал не закрывает, решение закрывает', async () => {
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world.w2 });
    const body = s.input(task);
    expect((await s.send('w1', task.id, body)).body.state).toBe('awaiting_review');
    expect(await k.run()).toContain('chief:report_review');
    await s.call('disp', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Повтор другой заявки' });
    await k.run(1);
    expect(await k.signal('report_review', task.id)).toMatchObject({ ended_at: null });
    expect((await s.act('chief', body.id, 'accept', {})).body.state).toBe('accepted');
    expect(await k.signal('report_review', task.id)).toMatchObject({ end_reason: 'accepted' });
  });

  it('принимает заместитель: отчёт удержан, сигнал открыт, решение закрыло сигнал и записано как заместителя', async () => {
    const master = s.world.master;
    const given = await k.call('admin', 'POST', `/services/${s.world.s1}/stand-ins`, { personId: master, kind: 'deputy', reason: 'Приказ (проверка)', endsAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(given.body).toMatchObject({ state: 'active' });
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world.w2 });
    const body = s.input(task);
    expect((await s.send('w1', task.id, body)).body.state).toBe('awaiting_review');
    expect(await k.signal('report_review', task.id)).toMatchObject({ ended_at: null });
    expect((await s.act('master', body.id, 'accept', {})).body).toMatchObject({ state: 'accepted' });
    expect(await k.signal('report_review', task.id)).toMatchObject({ end_reason: 'accepted' });
    const entry = await k.sql(`select details from audit.journal where object_id = $1 and action = 'tasks.report_accepted'`, [task.id]);
    expect(entry.rows[0].details.as).toBe('deputy');
  });
});

describe.skipIf(!url)('кому решать отчёт отключённого', () => {
  it('начальник и заместитель, без них диспетчер; аварийный сигнал отчёт не снимает', async () => {
    const off = (who: string, active: boolean) => k.call('admin', 'PATCH', `/people/${s.world[who as 'w1']}`, { active, reason: 'приказ' });
    /** Отчёт с недошедшим фото, автора отключили. Возвращает, кому пришёл сигнал об отчёте. */
    const told = async (task: { id: string }) => {
      const body = s.input(task, { photoIds: [randomUUID()] });
      expect((await s.send('w1', task.id, body)).body.state).toBe('uploading');
      await off('w1', false);
      await runReportSweep(k.t.appPool);
      await k.run();
      const mine = k.sent.filter((m) => m.data.signalKind === 'report_review' && m.data.reportId === body.id);
      await off('w1', true);
      await k.t.api.enroll('admin', s.world.w1, 'w1');
      return { id: body.id, to: mine.map((m) => m.who) };
    };
    for (const who of ['master', 'disp']) await k.call(who, 'PUT', '/me/device', { provider: 'fcm', token: `${k.t.api.prefix}.${who}-token-${'b'.repeat(20)}` });

    const urgent = await s.assigned('ул. Аварийная, 3');
    await k.call('disp', 'PATCH', `/tasks/${urgent.id}`, { priority: 'emergency' });
    const danger = await k.sql(`select id, kind from core.signals where task_id = $1 and ended_at is null`, [urgent.id]);
    const byDeputy = await told(urgent);
    expect(byDeputy.to).toContain('master');
    const still = await k.sql(`select id from core.signals where id = any($1) and ended_at is null`, [danger.rows.map((x) => x.id)]);
    expect(still.rows).toHaveLength(danger.rows.length);

    await k.sql(`update core.delegations set ended_at = now(), ended_by = $1, end_reason = 'проверка' where person_id = $2 and ended_at is null`, [s.world.chief, s.world.master]);
    expect((await told(await s.assigned())).to).toEqual(['chief']);
    await off('chief', false);
    const byDispatcher = await told(await s.assigned());
    expect(byDispatcher.to).toEqual(['disp']);
    expect((await s.act('disp', byDispatcher.id, 'accept', {})).status).toBe(403);
    expect((await s.act('disp', byDispatcher.id, 'recheck', { assigneeId: s.world.w2 })).body.state).toBe('recheck');
  });
});
