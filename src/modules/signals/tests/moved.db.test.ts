// Аварию передали в другую службу: новая узнаёт сразу, приём прежнего начальника снят, порядок не начинается заново.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other = '';
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест передача аварии');
  other = (await k.call('admin', 'POST', '/services', { title: 'ЖЭУ другое', deliveryMode: 'manual' })).body.id;
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('chiefb', ['chief'], 'chief', other);
  await k.person('masterb', ['master'], 'master', other);
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const emergencies = async (min = 0) => (await k.run(min)).filter((x) => x.endsWith(':emergency'));
const transfer = async (task: string, serviceId: string) => {
  const { version } = (await k.call('duty', 'GET', `/tasks/${task}`)).body;
  const res = await k.call('duty', 'POST', `/tasks/${task}/transfer`, { serviceId, reason: 'Их дом', version });
  expect([res.status, res.body.code]).toEqual([200, undefined]);
};
const gas = async () => {
  const house = (await k.sql(`insert into core.houses (org_id, address) values ($1, '{"text":"ул. Выдуманная, 9"}') returning id`, [k.orgId])).rows[0].id;
  const task = await k.phoneCall('Пахнет газом', k.ids.wt, house);
  expect(await emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
  return { task, signal: (await k.signal('emergency', task)).id as string };
};
const end = (task: string) => k.sql(`update core.tasks set status = 'closed' where id = $1`, [task]);

describe.skipIf(!url)('аварию передали в другую службу', () => {
  it('принял прежний начальник: приём снят, новый начальник узнал сразу и один раз, ступень прежняя', async () => {
    const { task, signal } = await gas();
    await k.call('chief', 'POST', `/signals/${signal}/accept`);
    await transfer(task, other);
    expect(await emergencies()).toEqual(['chiefb:emergency']);
    expect(k.sent.find((s) => s.who === 'chiefb')!.data.title).not.toContain('смены');
    expect(await k.signal('emergency', task)).toMatchObject({ id: signal, step: 0, accepted_by: null, handover_from: null });
    expect(await emergencies()).toEqual([]);
    expect(await emergencies(4)).toEqual([]);
    // Введённый заголовок видит тот, кто видит заявку; прежнему начальнику — вид работ.
    await k.sql(`update core.tasks set title = 'Петровой из 7-й плохо' where id = $1`, [task]);
    const shown = async (who: string) => (await k.call(who, 'GET', '/signals')).body.items.find((x: { id: string }) => x.id === signal);
    expect(await shown('chief')).toMatchObject({ title: 'Отопление', addressText: null });
    expect(await shown('chiefb')).toMatchObject({ title: 'Петровой из 7-й плохо' });
    // Никто не принял — следующая ступень, прежнего начальника не зовут.
    expect(await emergencies(6)).toEqual(['chiefb:emergency', 'duty:emergency']);
    expect((await k.call('chiefb', 'POST', `/signals/${signal}/accept`)).status).toBe(200);
    await end(task);
  });

  it('принял диспетчер: приём остаётся, новая служба всё равно узнаёт', async () => {
    const { task, signal } = await gas();
    await k.call('duty', 'POST', `/signals/${signal}/accept`);
    await transfer(task, other);
    expect(await emergencies()).toEqual(['chiefb:emergency']);
    expect(await k.signal('emergency', task)).toMatchObject({ step: 0, accepted_by: k.ids.duty });
    // Вернули обратно — первая служба тоже узнаёт заново.
    await transfer(task, k.ids.svc!);
    expect(await emergencies()).toEqual(['chief:emergency']);
    expect(await emergencies()).toEqual([]);
    await end(task);
  });

  it('связи не было: сообщение новой службе уходит позже, хотя сигнал принят', async () => {
    const { task, signal } = await gas();
    await k.call('duty', 'POST', `/signals/${signal}/accept`);
    await transfer(task, other);
    k.broken = true;
    expect(await emergencies()).toEqual([]);
    k.broken = false;
    expect(await emergencies(1)).toEqual(['chiefb:emergency']);
    await end(task);
  });
});

describe.skipIf(!url)('аварию передали, потом устранили', () => {
  it('устраняет новая служба, не прежняя; до этого работу не принять, срок прежний', async () => {
    const { task, signal } = await gas();
    const due = (await k.call('duty', 'GET', `/tasks/${task}`)).body.dueAt;
    await transfer(task, other);
    await emergencies();
    await k.call('duty', 'POST', `/tasks/${task}/assign`, { assigneeId: k.ids.masterb });
    expect((await k.call('masterb', 'POST', `/tasks/${task}/complete`, {})).status).toBe(200);
    expect((await k.call('chiefb', 'POST', `/tasks/${task}/confirm`, {})).body.code).toBe('emergency_active');
    expect([403, 404]).toContain((await k.call('chief', 'POST', `/signals/${signal}/resolve`, {})).status);
    expect((await k.signal('emergency', task)).ended_at).toBeNull();
    expect((await k.call('chiefb', 'POST', `/signals/${signal}/resolve`, {})).status).toBe(200);
    const closed = await k.call('chiefb', 'POST', `/tasks/${task}/confirm`, {});
    expect([closed.status, closed.body.status, closed.body.dueAt]).toEqual([200, 'closed', due]);
  });

  it('устранили до передачи: новой службе аварию не поднимают заново', async () => {
    const { task, signal } = await gas();
    expect((await k.call('chief', 'POST', `/signals/${signal}/resolve`, {})).status).toBe(200);
    await transfer(task, other);
    expect(await emergencies()).toEqual([]);
    expect(await emergencies(30)).toEqual([]);
    await end(task);
  });
});

describe.skipIf(!url)('служба сменилась у части аварии или вместе с темой', () => {
  it('передали одну заявку из группы: новая служба узнаёт, приём начальника остальных остаётся', async () => {
    const { task, signal } = await gas();
    const second = await k.phoneCall('Нет отопления', k.ids.wt);
    await k.sql(`update core.tasks set emergency_group = $2 where id = any($1::uuid[])`, [[task, second], task]);
    await emergencies();
    await k.call('chief', 'POST', `/signals/${signal}/accept`);
    await transfer(second, other);
    expect(await emergencies()).toEqual(['chiefb:emergency']);
    expect(await k.signal('emergency', task)).toMatchObject({ id: signal, accepted_by: k.ids.chief });
    await end(task);
    await end(second);
  });

  it('тему уточнили и служба сменилась: начальник узнаёт, хотя диспетчер сигнал уже принял', async () => {
    const task = await k.phoneCall('Пахнет газом', null, null);
    expect(await emergencies()).toEqual(['duty:emergency']);
    await k.call('duty', 'POST', `/signals/${(await k.signal('emergency', task)).id}/accept`);
    const { version } = (await k.call('duty', 'GET', `/tasks/${task}`)).body;
    const res = await k.call('duty', 'POST', `/tasks/${task}/classify`, { workTypeId: k.ids.wt, serviceId: k.ids.svc, version });
    expect([res.status, res.body.code]).toEqual([200, undefined]);
    expect(await emergencies()).toEqual(['chief:emergency']);
    await end(task);
  });
});
