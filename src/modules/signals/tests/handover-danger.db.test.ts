// Опасность назвали в словах о передаче между службами: просьба, отказ, решение диспетчера, запись прежнего исполнителя. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other = '';
let houses = 700;
const GAS = 'Не наше: в подвале пахнет газом';

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест слова передачи');
  other = (await k.call('admin', 'POST', '/services', { title: 'ЖЭУ другое', deliveryMode: 'manual' })).body.id;
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.person('chiefb', ['chief'], 'chief', other);
  await k.person('workerb', ['worker'], 'worker', other);
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const task = async (text = 'Течёт батарея') => {
  const { rows } = await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }]);
  return k.phoneCall(text, k.ids.wt!, rows[0].id);
};
const ok = async (who: string, path: string, body?: object) => {
  const res = await k.call(who, 'POST', path, body);
  expect([path, res.status < 300, res.body?.code]).toEqual([path, true, undefined]);
  return res.body;
};
const ask = (id: string, reason = 'Это их дом') => ok('chief', `/tasks/${id}/handovers`, { serviceId: other, reason });
const live = async (id: string) => {
  await k.run();
  return (await k.sql(`select 1 from core.signals s join core.tasks t on coalesce(t.emergency_group, t.id) = s.subject_id
    where t.id = $1 and s.kind = 'emergency' and s.ended_at is null`, [id])).rows.length;
};
const mentions = async (id: string) =>
  (await k.sql(`select action from audit.journal where object_type = 'task' and object_id = $1 and details ? 'hazard' order by created_at`, [id])).rows.map((r) => r.action);
const get = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;

describe.skipIf(!url)('причина просьбы и отказа', () => {
  it('просьба: тревога сразу, срок ответа аварийный, заявка у прежней службы; согласие тревогу не повторяет', async () => {
    const id = await task();
    const h = await ask(id, GAS);
    expect(Date.parse(h.respondBy) - Date.parse(h.requestedAt)).toBeLessThan(11 * 60_000);
    expect(await live(id)).toBe(1);
    expect(await get(id)).toMatchObject({ hazard: 'gas', serviceId: k.ids.svc });
    expect((await k.end(id)).status).toBe(200);
    await ok('chiefb', `/handovers/${h.id}/accept`);
    expect([await live(id), await mentions(id)]).toEqual([0, ['tasks.handover_requested']]);
    expect((await get(id)).serviceId).toBe(other);
  });

  it('просьба к живой аварии: по прежней карточке её не закончить', async () => {
    const id = await task('Пахнет газом');
    expect(await live(id)).toBe(1);
    const { dangersVersion } = await k.card(id);
    await ask(id, 'Газом пахнет сильнее, это их стояк');
    expect((await k.end(id, 'resolve', { dangersVersion })).body.code).toBe('new_danger');
    expect(await live(id)).toBe(1);
  });

  it('отказ: тревога, а спор уходит диспетчеру', async () => {
    const id = await task();
    const h = await ask(id);
    expect(await live(id)).toBe(0);
    expect(await ok('chiefb', `/handovers/${h.id}/decline`, { reason: GAS })).toMatchObject({ state: 'dispute' });
    expect([await live(id), await mentions(id)]).toEqual([1, ['tasks.handover_declined']]);
  });
});

describe.skipIf(!url)('решение диспетчера и обычные причины', () => {
  it.each([['оставил у прежней', 'svc', 'tasks.handover_kept'], ['передал другой', 'other', 'tasks.transfer']])(
    'решение диспетчера, %s: тревога у той службы, где заявка', async (_, where, action) => {
      const id = await task();
      const h = await ask(id);
      await ok('chiefb', `/handovers/${h.id}/decline`, { reason: 'Не наш дом' });
      const serviceId = where === 'other' ? other : k.ids.svc;
      await ok('duty', `/handovers/${h.id}/settle`, { serviceId, reason: GAS });
      expect([await live(id), await mentions(id)]).toEqual([1, [action]]);
      expect(k.sent.map((s) => s.who)).toContain(where === 'other' ? 'chiefb' : 'chief');
    });

  it('диспетчер передал сам: тревога в новой службе', async () => {
    const id = await task();
    await ok('duty', `/tasks/${id}/transfer`, { serviceId: other, reason: GAS });
    expect([await live(id), await mentions(id)]).toEqual([1, ['tasks.transfer']]);
  });

  it('опасности уже нет или речь не о ней: тревоги нет, срок ответа обычный', async () => {
    for (const reason of ['Запах газа устранён, а дом их', 'Это их дом']) {
      const id = await task();
      const h = await ask(id, reason);
      expect(Date.parse(h.respondBy) - Date.parse(h.requestedAt)).toBeGreaterThan(29 * 60_000);
      expect([await live(id), await mentions(id)]).toEqual([0, []]);
    }
  });
});

describe.skipIf(!url)('запись прежнего исполнителя после передачи', () => {
  const passed = async () => {
    const id = await task();
    await ok('chief', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await ok('worker', `/tasks/${id}/start`);
    await ok('duty', `/tasks/${id}/transfer`, { serviceId: other, reason: 'Их дом' });
    return id;
  };

  it('заявка в работе: тревога по ней', async () => {
    const id = await passed();
    await ok('worker', `/tasks/${id}/notes`, { text: 'Когда уходил, в подвале пахло газом' });
    expect([await live(id), await mentions(id)]).toEqual([1, ['tasks.note']]);
  });

  it('заявку уже закрыли: тревога по новой заявке в той же службе, закрытая не меняется', async () => {
    const id = await passed();
    await ok('chiefb', `/tasks/${id}/assign`, { assigneeId: k.ids.workerb });
    await ok('workerb', `/tasks/${id}/complete`, {});
    await ok('chiefb', `/tasks/${id}/confirm`, {});
    await ok('worker', `/tasks/${id}/notes`, { text: 'Когда уходил, в подвале пахло газом' });
    const next = (await k.sql(`select details->>'continuedAs' as id from audit.journal where object_id = $1 and details ? 'continuedAs'`, [id])).rows[0]?.id;
    expect(await live(next)).toBe(1);
    expect(await get(next)).toMatchObject({ status: 'new', hazard: 'gas', serviceId: other });
    expect(await get(id)).toMatchObject({ status: 'closed', hazard: null });
  });
});
