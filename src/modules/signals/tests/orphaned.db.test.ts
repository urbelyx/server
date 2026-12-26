// Работника отключили, а открытые заявки остались за ним. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
const task = async (assignee: string, start = false): Promise<string> => {
  const { body } = await k.call('disp', 'POST', '/tasks', { workTypeId: k.ids.wt, title: 'Холодно', address: { text: 'ул. Выдуманная, 1' } });
  expect((await k.call('disp', 'POST', `/tasks/${body.id}/assign`, { assigneeId: k.ids[assignee] })).status).toBe(200);
  if (start) expect((await k.call(assignee, 'POST', `/tasks/${body.id}/start`)).status).toBe(200);
  return body.id;
};
const setActive = async (name: string, active: boolean) =>
  expect((await k.call('admin', 'PATCH', `/people/${k.ids[name]}`, { active, reason: 'приказ' })).status).toBe(200);
const get = async (id: string) => (await k.call('disp', 'GET', `/tasks/${id}`)).body;
const count = async (id: string) =>
  (await k.sql(`select count(*)::int as n from core.signals where task_id = $1 and kind = 'needs_manual' and ended_at is null`, [id])).rows[0].n;

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест отключённый работник');
  await k.person('disp', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('w1', ['worker'], 'worker');
  await k.person('w2', ['worker'], 'worker');
  await k.person('w3', ['worker'], 'worker');
  await k.person('w4', ['worker'], 'worker');
  await k.shift('disp', -60, 600);
}, 60_000);
afterAll(async () => k?.close());

describe.skipIf(!url)('заявки отключённого работника', () => {
  it('диспетчер узнаёт сразу, начальник через полчаса; заявка остаётся за работником, пока её не передал человек', async () => {
    const [waiting, started] = [await task('w1'), await task('w1', true)];
    await k.run();
    expect(await count(waiting)).toBe(0);
    await setActive('w1', false);
    expect((await k.run()).filter((x) => x.endsWith('needs_manual'))).toEqual(['disp:needs_manual', 'disp:needs_manual']);
    expect((await k.run()).filter((x) => x.endsWith('needs_manual'))).toEqual([]);
    expect(await get(waiting)).toMatchObject({ assigneeId: k.ids.w1, status: 'assigned' });
    expect(await get(started)).toMatchObject({ assigneeId: k.ids.w1, status: 'in_progress' });
    expect((await k.run(31)).filter((x) => x === 'chief:needs_manual')).toHaveLength(2);

    for (const id of [waiting, started]) {
      expect((await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.w2 })).status).toBe(200);
    }
    await k.run();
    expect([await count(waiting), await count(started)]).toEqual([0, 0]);
    expect(await k.signal('needs_manual', started)).toMatchObject({ end_reason: 'cause_gone' });
  });

  it('работника включили снова — сигнал уходит сам, второго нет; заявка по-прежнему его', async () => {
    const id = await task('w3');
    const all = async () => (await k.sql(`select 1 from core.signals where task_id = $1 and kind = 'needs_manual'`, [id])).rowCount;
    await setActive('w3', false);
    await k.run();
    expect(await count(id)).toBe(1);
    // Включили и снова отключили между проверками: сигнал тот же, никого заново не оповещает.
    await setActive('w3', true);
    await setActive('w3', false);
    expect((await k.run()).filter((x) => x.endsWith('needs_manual'))).toEqual([]);
    await setActive('w3', true);
    expect((await k.run()).filter((x) => x.endsWith('needs_manual'))).toEqual([]);
    await k.run(120);
    expect([await count(id), await all()]).toEqual([0, 1]);
    expect(await get(id)).toMatchObject({ assigneeId: k.ids.w3, status: 'assigned' });
  });

});

describe.skipIf(!url)('какие заявки отключённого дают сигнал', () => {
  it('авария в работе у отключённого: сигнал приходит, даже если саму аварию уже приняли', async () => {
    const id = await task('w4', true);
    expect((await k.call('disp', 'PATCH', `/tasks/${id}`, { description: 'Прорвало трубу, хлещет кипяток' })).status).toBe(200);
    await k.run();
    const emergency = await k.signal('emergency', id);
    expect((await k.call('disp', 'POST', `/signals/${emergency.id}/accept`)).status).toBe(200);
    await setActive('w4', false);
    expect(await k.run()).toContain('disp:needs_manual');
  });

  it('выполненная, отменённая и «тихая» заявки сигнала не создают', async () => {
    const ids = [await task('w2'), await task('w2'), await task('w2')];
    await k.sql(`update core.tasks set status = 'done', done_at = now() where id = $1`, [ids[0]]);
    await k.sql(`update core.tasks set status = 'cancelled' where id = $1`, [ids[1]]);
    await k.sql(`update core.tasks set quiet = true where id = $1`, [ids[2]]);
    await setActive('w2', false);
    await k.run();
    for (const id of ids) expect(await count(id)).toBe(0);
  });
});

describe.skipIf(!url)('отключили того, кому ушёл сигнал', () => {
  it('принял и отключён — сигнал снова ждёт другого; единственный принимающий отключён — приёмка сразу у ответственного', async () => {
    await k.person('disp2', ['dispatcher']);
    await k.person('hr', ['personnel']);
    await k.person('w4x', ['worker'], 'worker');
    await k.shift('disp2', -60, 600);
    const orphan = await task('w3');
    await setActive('w3', false);
    await k.run();
    const { id } = await k.signal('needs_manual', orphan);
    expect((await k.call('disp2', 'POST', `/signals/${id}/accept`)).status).toBe(200);
    await setActive('disp2', false);
    expect(await k.run(1)).toContain('disp:needs_manual');
    expect(await k.signal('needs_manual', orphan)).toMatchObject({ accepted_by: null });

    await setActive('w3', true);
    const done = await task('w4x');
    await k.call('w4x', 'POST', `/tasks/${done}/complete`, { note: 'Готово' });
    expect(await k.run()).toContain('chief:review');
    await setActive('chief', false);
    expect(await k.run(1)).toContain('hr:review');
    expect((await k.run(2)).filter((x) => x.endsWith(':review'))).toEqual([]);
    expect(await get(done)).toMatchObject({ status: 'done' });
  });
});
