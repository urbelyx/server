import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { runEscalation } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
const overdue = (id: string, min: number) => k.sql(`update core.tasks set due_at = now() - make_interval(mins => $2) where id = $1`, [id, min]);
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест порядок');
  await k.person('d1', ['dispatcher']);
  await k.person('d2', ['dispatcher']);
  await k.person('lead', ['chief'], 'chief', k.ids.desk);
  await k.person('chief', ['chief'], 'chief');
  await k.person('deputy', ['master'], 'master');
  await k.person('boss', ['director']);
  await k.person('worker', ['worker'], 'worker');
  await k.shift('d1', -60, 600);
  await k.sql(`insert into core.delegations (org_id, service_id, person_id, kind, starts_at, reason, created_by)
    values ($1, $2, $3, 'deputy', now() - interval '1 hour', 'Тест', $4)`, [k.orgId, k.ids.svc, k.ids.deputy, k.ids.chief]);
  await k.sql(`update core.organizations set signals_since = now() - interval '1 hour' where id = $1`, [k.orgId]);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('просрочка', () => {
  it('начальнику, через час заместителю, ещё через час дежурному; директору — никогда', async () => {
    const id = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await overdue(id, 1);
    expect(await k.run()).toEqual(['chief:overdue']);
    expect(await k.run(61)).toEqual(['deputy:overdue']);
    expect(await k.run(122)).toEqual(['d1:overdue']);
    expect(await k.run(363)).toEqual(['chief:overdue', 'd1:overdue', 'deputy:overdue']);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [id]);
  });

  it('начальника нет — сразу заместителю; срок перенесли — сигнал закрыт', async () => {
    await k.absent('chief');
    const id = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await overdue(id, 1);
    expect(await k.run()).toEqual(['deputy:overdue']);
    await overdue(id, -500);
    await k.run(1);
    expect(await k.signal('overdue', id)).toMatchObject({ end_reason: 'cause_gone' });
    await k.back('chief');
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [id]);
  });

});

describe.skipIf(!url)('сводка', () => {
  it('просрочено до обновления: сигнала нет, в сводке есть; сводка — раз в день и только директору', async () => {
    const id = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await overdue(id, 600);
    expect(await k.run()).toEqual([]);
    const d = await k.call('boss', 'GET', '/signals/digest');
    expect(d.body.overdue.map((x: { taskId: string }) => x.taskId)).toContain(id);
    expect(d.body.overdue[0].responsible).toEqual([{ id: k.ids.chief, name: 'Тест chief' }]);
    expect((await k.call('chief', 'GET', '/signals/digest')).status).toBe(403);
    await k.setRules((r) => ({ ...r, digestAt: '00:00' }));
    const digests = [];
    for (const m of [24 * 60, 24 * 60 + 1]) { await k.run(m); digests.push(...k.sent.filter((s) => s.data.type === 'digest').map((s) => s.who)); }
    expect(digests).toEqual(['boss']);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [id]);
  });

});

describe.skipIf(!url)('рабочее время', () => {
  it('ночью обычный сигнал ждёт утра, аварийный — нет', async () => {
    const week = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, { open: false, from: '08:00', to: '17:00' }]));
    const tomorrow = new Date(Date.now() + 30 * 3600_000).toISOString().slice(0, 10);
    await k.setRules((r) => ({ ...r, workHours: { mode: 'schedule', timezone: 'UTC', week: { ...week, mon: { open: true, from: '08:00', to: '17:00' } },
      closedDates: [new Date().toISOString().slice(0, 10), tomorrow], openDates: [] } }));
    const late = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await overdue(late, 1);
    expect(await k.run()).toEqual([]);
    const gas = await k.phoneCall('Пахнет газом', k.ids.wt, null);
    expect(await k.run()).toEqual(['chief:emergency', 'd1:emergency']);
    await k.anyTime();
    expect(await k.run(16)).toContain('chief:overdue');
    await k.sql(`update core.tasks set status = 'closed' where id = any($1::uuid[])`, [[late, gas]]);
  });
});

describe.skipIf(!url)('не взяли в работу', () => {
  it('мастеру один сигнал, а не два; без исполнителя дальше — начальнику', async () => {
    const id = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await k.sql(`update core.tasks set due_at = now() + interval '2 days' where id = $1`, [id]);
    await runEscalation(k.t.appPool, new Date(Date.now() + 31 * 60_000));
    expect(await k.run(31)).toEqual(['deputy:not_taken']);
    expect(await k.run(92)).toEqual(['chief:not_taken']);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [id]);
  });
});

describe.skipIf(!url)('неизвестная тема', () => {
  it('дежурному; взял на разбор — другой не может; не разобрал — сигнал и разбор свободны; повтор с резервным', async () => {
    const id = await k.phoneCall('Что-то случилось', null, null);
    expect(await k.run()).toEqual(['d1:unclassified']);
    expect(await k.run(16)).toEqual(['d1:unclassified', 'lead:unclassified']);
    const s = await k.signal('unclassified', id);
    expect((await k.call('d1', 'POST', `/signals/${s.id}/accept`)).status).toBe(200);
    expect((await k.call('d2', 'GET', `/tasks/${id}`)).body.triage.by.name).toBe('Тест d1');
    const no = await k.call('d2', 'POST', `/tasks/${id}/classify`, { workTypeId: k.ids.wt });
    expect([no.status, no.body.code]).toEqual([409, 'triage_taken']);
    expect((await k.call('d2', 'POST', `/tasks/${id}/triage`)).status).toBe(409);
    expect(await k.run(18)).toContain('d1:unclassified');
    expect((await k.call('d2', 'GET', `/tasks/${id}`)).body.triage).toBeNull();
    expect((await k.call('d2', 'POST', `/tasks/${id}/triage`)).body.triage.by.name).toBe('Тест d2');
    expect((await k.signal('unclassified', id)).accepted_by).toBe(k.ids.d2);
    expect((await k.call('d1', 'POST', `/tasks/${id}/triage`, { takeOver: true })).body.triage.by.name).toBe('Тест d1');
    const done = await k.call('d1', 'POST', `/tasks/${id}/classify`, { workTypeId: k.ids.wt });
    expect(done.body).toMatchObject({ workTypeId: k.ids.wt, triage: null, originalText: 'Что-то случилось', originalTopic: 'Прочее' });
    await k.run(19);
    expect(await k.signal('unclassified', id)).toMatchObject({ end_reason: 'cause_gone' });
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [id]);
  });
});

describe.skipIf(!url)('приёмка', () => {
  it('ответственным сразу, через сутки ещё раз, через трое — в сводке; возврат очищает время', async () => {
    const id = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await k.call('d1', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await k.call('worker', 'POST', `/tasks/${id}/complete`, {});
    expect(await k.run()).toEqual(['chief:review', 'deputy:review']);
    const card = async () => (await k.call('d1', 'GET', `/tasks/${id}`)).body;
    expect(await card()).toMatchObject({ review: { level: 'waiting', responsible: [{ name: 'Тест chief' }, { name: 'Тест deputy' }] } });
    expect(await k.run(23 * 60)).toEqual([]);
    expect(await k.run(24 * 60 + 1)).toEqual(['chief:review', 'deputy:review']);
    expect((await card()).review.level).toBe('reminded');
    await k.sql(`update core.tasks set done_at = now() - interval '73 hours' where id = $1`, [id]);
    expect((await card()).review.level).toBe('digest');
    expect((await k.call('boss', 'GET', '/signals/digest')).body.reviews.map((x: { taskId: string }) => x.taskId)).toContain(id);
    await k.call('chief', 'POST', `/tasks/${id}/return`, { reason: 'Тест' });
    expect(await card()).toMatchObject({ doneAt: null, review: null });
  });
});
