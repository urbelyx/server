// Одно обращение, две связанные заявки (решение владельца 25.12.2026): делит диспетчер, обращение остаётся одним, второй раз людей не зовут. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест разделить');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const create = async (text: string, houseId = k.ids.house, who = 'duty') => (await k.call(who, 'POST', '/tasks', {
  workTypeId: k.ids.wt, title: 'Отопление', description: text, applicantPhone: '+7 900 000-00-01', address: { houseId, text: 'ул. Выдуманная, 1', premise: '7' },
})).body;
const split = (id: string, b: object = {}, who = 'duty') => k.call(who, 'POST', `/tasks/${id}/split`, { workTypeId: k.ids.wt2, description: 'Дверь не закрывается', ...b });
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];

describe.skipIf(!url)('разделить обращение', () => {
  it('вторая заявка: те же адрес, телефон и время, связь видна у всех; слова жителя и телефон в связи не попадают', async () => {
    const one = await create('Холодная батарея и дверь не закрывается');
    await k.sql(`update core.tasks set received_at = now() - interval '40 minutes' where id = $1`, [one.id]);
    const r = await split(one.id);
    expect(r.status).toBe(201);
    const first = await k.task(one.id);
    expect(r.body).toMatchObject({ applicantPhone: '+7 900 000-00-01', description: 'Дверь не закрывается', status: 'new', workTypeId: k.ids.wt2, receivedAt: first.receivedAt });
    expect(r.body.address).toMatchObject({ houseId: k.ids.house, premise: '7' });
    expect(Date.parse(r.body.dueAt) - Date.parse(first.receivedAt)).toBe(120 * 60_000);
    expect(r.body.linked).toEqual([{ id: one.id, number: one.number, title: 'Отопление', serviceName: 'ЖЭУ сигналы', status: 'new', first: true }]);
    // Делят отделённую: связь всё равно с первой, и все три видят друг друга.
    const third = (await split(r.body.id, { description: 'Лампа' })).body;
    expect(third.linked.map((x: { id: string; first: boolean }) => [x.id, x.first])).toEqual([[one.id, true], [r.body.id, false]]);
    expect((await k.task(one.id)).linked).toHaveLength(2);
    const items = (await k.call('duty', 'GET', `/tasks/${one.id}/history`)).body.items as { action: string; reason: string; toStatus: string | null }[];
    expect(items.filter((x) => x.action === 'split').map((x) => [x.reason, x.toStatus])).toEqual([[`№${r.body.number}`, null]]);
  });

  it('делит только диспетчер; закрытую, из прошлого и по старой карточке нельзя', async () => {
    const one = await create('Холодно');
    expect((await split(one.id, {}, 'chief')).status).toBe(403);
    expect((await split(one.id, {}, 'worker')).status).toBe(403);
    expect((await split(one.id, { description: '   ' })).status).toBe(400);
    const both = await Promise.all([split(one.id, { expectedVersion: one.version }), split(one.id, { expectedVersion: one.version })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await k.task(one.id)).linked).toHaveLength(1);
    await k.sql(`update core.tasks set quiet = true where id = $1`, [one.id]);
    expect(code(await split(one.id))).toEqual([409, 'quiet_task']);
    await k.sql(`update core.tasks set quiet = false, status = 'closed', closed_at = now() where id = $1`, [one.id]);
    expect(code(await split(one.id))).toEqual([409, 'bad_status']);
  });

  it('половинки — одно обращение: три звонка из дома дают «возможную аварию», один разделённый натрое — нет', async () => {
    const h = await k.home('ул. Выдуманная, 31');
    const one = await create('Холодно', h.id);
    await split(one.id);
    await split(one.id, { description: 'Лампа' });
    await h.call('Холодно');
    expect((await k.task(one.id)).emergency).toBe(false);
    expect((await k.call('duty', 'GET', `/houses/${h.id}/now`)).body.today).toEqual({ requests: 2, premises: 1 });
    await h.call('Холодно');
    expect((await k.task(one.id)).emergency).toBe(true);
    await h.done();
  });
});

describe.skipIf(!url)('разделить обращение об опасности', () => {
  it('о том же газе второй раз не зовут, заявки в одной аварии; о новой беде зовут', async () => {
    const h = await k.home('ул. Выдуманная, 32');
    const one = await create('Пахнет газом, дверь не закрывается', h.id);
    expect(await k.emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    const part = (await split(one.id, { description: 'Пахнет газом' })).body;
    expect(part).toMatchObject({ emergency: true, hazard: 'gas' });
    expect((await k.card(part.id)).id).toBe((await k.card(one.id)).id);
    expect(await k.emergencies()).toEqual([]);
    const door = (await split(one.id)).body;
    expect(door).toMatchObject({ emergency: false, hazard: null });
    const fire = (await split(one.id, { description: 'В подвале пожар' })).body;
    expect(fire.emergency).toBe(true);
    expect(await k.emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    await h.done();
  });
});
