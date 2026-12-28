// Опасность в словах отчёта с телефона поднимает тревогу (третье ревью Codex, решение владельца 24.12.2026). Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';
import { Kit } from './kit.ts';

usePhotosDir();
let k: Kit;
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Слова отчёта');
  s = new Scene(k.t);
  await s.build();
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 600);
  for (const who of ['w1', 'w2', 'chief', 'master']) await k.call(who, 'PUT', '/me/device', { provider: 'fcm', token: `${k.t.api.prefix}.${who}-token-${'a'.repeat(20)}` });
});
afterAll(async () => k?.close());

type Task = { id: string; number: number };
const GAS = 'Кран заменил. В подвале сильно пахнет газом';
const DONE = 'Запах газа устранён, соединение подтянул';
const started = async () => (await s.call('w1', 'POST', `/tasks/${(await s.assigned()).id}/start`)).body;
const reassign = (t: Task) => s.call('disp', 'POST', `/tasks/${t.id}/assign`, { assigneeId: s.world.w2 });
const send = async (t: Task, text: string, extra: object = {}) => {
  const body = s.input(t, { text, ...extra });
  return { body, res: (await s.send('w1', t.id, body)).body };
};
const held = async (text = 'Заменил кран') => {
  const task = await s.assigned();
  await reassign(task);
  return { task, id: (await send(task, text)).body.id };
};
const live = async (id: string) =>
  (await k.sql(`select s.id from core.signals s join core.tasks t on coalesce(t.emergency_group, t.id) = s.subject_id
    where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [id])).rows.length;
const mentions = async (id: string) =>
  (await k.sql(`select 1 from audit.journal where object_type = 'task' and object_id = $1 and details ? 'hazard'`, [id])).rows.length;
const continued = async (id: string): Promise<string[]> =>
  (await k.sql(`select details->>'continuedAs' as id from audit.journal where object_id = $1 and details ? 'continuedAs' order by created_at`, [id])).rows.map((r) => r.id);

describe.skipIf(!url)('текст отчёта говорит об опасности', () => {
  it('[3-E1] обычный отчёт: работа сдана, тревога поднята один раз; повтор отправки её не повторяет', async () => {
    const task = await started();
    const { body, res } = await send(task, GAS);
    expect(res.state).toBe('submitted');
    await k.run();
    expect([await live(task.id), await mentions(task.id)]).toEqual([1, 1]);
    const { dangersVersion } = await k.card(task.id);
    expect((await s.send('w1', task.id, body)).body.state).toBe('submitted');
    expect(await mentions(task.id)).toBe(1);
    expect((await k.card(task.id)).dangersVersion).toBe(dangersVersion);
    expect((await s.call('chief', 'POST', `/tasks/${task.id}/confirm`)).body.code).toBe('emergency_active');
    expect((await k.end(task.id)).status).toBe(200);
    expect((await s.send('w1', task.id, body)).status).toBeLessThan(300);
    await k.run();
    expect(await live(task.id)).toBe(0);
  });

  it('[3-E1] тревога не ждёт фото, а последнее фото её не повторяет', async () => {
    const task = await started();
    const photo = randomUUID();
    const { body, res } = await send(task, GAS, { photoIds: [photo] });
    expect(res.state).toBe('uploading');
    await k.run();
    expect(await live(task.id)).toBe(1);
    expect((await s.photo('w1', body.id, photo)).body.state).toBe('submitted');
    expect(await mentions(task.id)).toBe(1);
  });
});

describe.skipIf(!url)('слова отчёта и решение по аварии', () => {
  it('[3-E1] отчёт написан до «Авария устранена», дошёл после — новый сигнал, решает человек', async () => {
    const task = await started();
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { description: 'Капает кран. Пахнет газом' });
    await k.run();
    expect((await k.end(task.id)).status).toBe(200);
    await k.run();
    expect(await live(task.id)).toBe(0);
    await send(task, GAS);
    await k.run();
    expect(await live(task.id)).toBe(1);
  });

  it('[3-E1] «запах газа устранён» ложной тревоги не даёт, «устранили, но снова пахнет» — даёт', async () => {
    const calm = await started();
    await send(calm, DONE);
    const again = await started();
    await send(again, 'Запах газа устранили, но сейчас снова пахнет газом');
    await k.run();
    expect([await live(calm.id), await live(again.id)]).toEqual([0, 1]);
  });

  it('[3-E1] отчёт прежнего исполнителя с опасностью не закрывает заявку, пока авария идёт', async () => {
    const { task, id } = await held(GAS);
    await k.run();
    expect(await live(task.id)).toBe(1);
    expect((await s.act('chief', id, 'accept', {})).body.code).toBe('emergency_active');
    expect((await k.end(task.id)).status).toBe(200);
    expect((await s.act('chief', id, 'accept', {})).body.state).toBe('accepted');
    expect((await s.task(task.id)).status).toBe('closed');
  });
});

describe.skipIf(!url)('слова вокруг отчёта', () => {
  it('[3-E2] «Сделал другое», заключение и причина отказа: опасность замечена', async () => {
    const own = await started();
    await s.call('disp', 'PATCH', `/tasks/${own.id}`, { address: { ...(await s.task(own.id)).address, premise: '9' } });
    const { body, res } = await send(own, 'Заменил кран');
    expect((await s.act('w1', body.id, 'confirm', { contentStamp: res.contentStamp, otherWork: 'Перекрыл стояк, пахнет газом' })).status).toBe(200);
    const opinion = await held();
    expect((await s.act('master', opinion.id, 'opinion', { text: 'Был на месте, пахнет газом' })).status).toBe(200);
    const reject = await held();
    expect((await s.act('chief', reject.id, 'reject', { reason: 'Жители говорят, пахнет газом' })).status).toBe(200);
    await k.run();
    expect([await live(own.id), await live(opinion.task.id), await live(reject.task.id)]).toEqual([1, 1, 1]);
  });
});

describe.skipIf(!url)('заявка уже отменена', () => {
  it('[3-E3] опасность из отчёта заводит новую заявку со ссылкой на прежнюю; дальше слова идут в неё', async () => {
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Повтор другой заявки' });
    const { body, res } = await send(task, GAS);
    expect(res.state).toBe('awaiting_review');
    await s.send('w1', task.id, body);
    const [next, ...more] = await continued(task.id);
    expect(more).toEqual([]);
    await k.run();
    expect((await s.task(task.id)).status).toBe('cancelled');
    expect(await s.task(next!)).toMatchObject({ hazard: 'gas', serviceId: s.world.s1, address: { text: task.address.text }, description: `Из отчёта по заявке №${task.number}: ${GAS}` });
    expect(await live(next!)).toBe(1);
    await s.act('master', body.id, 'opinion', { text: 'Проверил, снова пахнет газом' });
    expect(await continued(task.id)).toEqual([next, next]);
    expect(await mentions(next!)).toBe(2);
    expect((await s.call('disp', 'GET', `/tasks/${next}/notes`)).body.items).toMatchObject([{ text: 'Проверил, снова пахнет газом' }]);
  });

  it('[3-E3] отчёт во весь предел с опасностью в конце: новая заявка есть, полный текст отчёта в ней', async () => {
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Повтор другой заявки' });
    const text = `${'Осмотрел стояк на кухне. '.repeat(80).slice(0, 1985)} Пахнет газом.`;
    await send(task, text);
    const [next] = await continued(task.id);
    expect(await s.task(next!)).toMatchObject({ hazard: 'gas', originalText: text });
  });

  it('[3-E3] без опасности новая заявка не нужна', async () => {
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Повтор другой заявки' });
    await send(task, DONE);
    expect(await continued(task.id)).toEqual([]);
  });
});

describe.skipIf(!url)('кого зовут разбирать отчёт', () => {
  it('[3-E4] автор отчёта сам принимает работу в службе — сигнал о его отчёте идёт другим', async () => {
    const both = await s.person('both', ['worker', 'chief'], [{ serviceId: s.world.s1, position: 'chief' }]);
    await k.call('both', 'PUT', '/me/device', { provider: 'fcm', token: `${k.t.api.prefix}.both-token-${'a'.repeat(20)}` });
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: both });
    await reassign(task);
    expect((await s.send('both', task.id, s.input(task))).body.state).toBe('awaiting_review');
    const reached: string[] = [];
    for (const at of [0, 60, 24 * 60, 48 * 60, 96 * 60]) {
      await k.run(at);
      reached.push(...k.sent.filter((m) => m.data.signalKind === 'report_review' && m.data.taskId === task.id).map((m) => m.who));
    }
    const { rows } = await k.sql(`select r.person_id as id from core.signal_recipients r join core.signals s on s.id = r.signal_id
      where s.kind = 'report_review' and s.task_id = $1`, [task.id]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.id)).not.toContain(both);
    expect(reached).toContain('chief');
    expect(reached).not.toContain('both');
  });
});
