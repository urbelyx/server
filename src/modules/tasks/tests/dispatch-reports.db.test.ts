// Стык подбора и отчётов с телефона: принявший предложение — такой же исполнитель, как назначенный.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';

usePhotosDir();
const k = new Kit(['w1', 'w2']);
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  await k.start('Тест подбор и отчёты');
  s = new Scene(k.t);
  for (const w of k.names) await k.shift(w, -1, 10);
}, 60_000);
afterEach(async () => (url ? k.clear() : undefined));
afterAll(async () => k.t?.close());

/** Заявка, взятая через предложение; карточка — какой её видит взявший. */
async function taken() {
  const x = await k.task({ address: { text: 'ул. Отчётная, 1', premise: '5', entrance: '1' }, description: 'Капает кран' });
  const [who] = await k.pending(x.id);
  return { who: who!, task: (await k.accept(who!, x.id)).body };
}

describe.skipIf(!url)('отчёт того, кто взял заявку через предложение', () => {
  it('принимается; тому, кто предложение получил, но не взял, — «не найдено»', async () => {
    const { who, task } = await taken();
    const other = k.names.find((n) => n !== who)!;
    expect((await s.send(other, task.id, s.input(task))).status).toBe(404);
    expect((await s.send(who, task.id, s.input(task))).body).toMatchObject({ state: 'submitted', revision: 1 });
    expect((await k.get(task.id)).status).toBe('done');
  });

  it('карточку поправили — ждёт подтверждения работника', async () => {
    const { who, task } = await taken();
    await k.call('disp', 'PATCH', `/tasks/${task.id}`, { address: { ...task.address, entrance: '2' } });
    const held = (await s.send(who, task.id, s.input(task))).body;
    expect(held).toMatchObject({ state: 'awaiting_worker', holdReason: 'content_changed' });
    expect((await s.act(who, held.id, 'confirm', { contentStamp: held.contentStamp })).body.state).toBe('submitted');
  });

  it('заявку передали и предлагают другим: отчёт прежнего на разборе; приняли — предложения исчезли', async () => {
    const { who, task } = await taken();
    const svc2 = (await k.call('admin', 'POST', '/services', { title: `Участок ${randomUUID()}`, deliveryMode: 'on_duty' })).body.id as string;
    const join = async (name: string, position: string) => {
      const id = (await k.call('admin', 'POST', '/people', { name: `Тест ${name}`, roles: [position], memberships: [{ serviceId: svc2, position }] })).body.id as string;
      await k.t.api.enroll('admin', id, name);
      return (k.ids[name] = id);
    };
    const next = await join('w9', 'worker');
    await join('chief2', 'chief');
    await k.call('admin', 'PUT', `/people/${next}/specialties`, { specialties: ['plumber'] });
    await k.shift('w9', -1, 10, svc2);
    expect((await k.call('disp', 'POST', `/tasks/${task.id}/transfer`, { serviceId: svc2, reason: 'Не наш дом' })).status).toBe(200);
    await k.run();
    expect(await k.pending(task.id)).toEqual(['w9']);

    const held = (await s.send(who, task.id, s.input(task))).body;
    expect(held.state).not.toBe('submitted');
    if (held.state === 'awaiting_worker') await s.act('chief2', held.id, 'take-over');
    expect(await s.act('chief2', held.id, 'accept', {})).toMatchObject({ status: 200, body: { state: 'accepted' } });
    expect(await k.get(task.id)).toMatchObject({ status: 'closed', dispatch: null });
    expect(await k.pending(task.id)).toEqual([]);
    expect(await k.accept('w9', task.id)).toMatchObject({ status: 409 });
  });
});
