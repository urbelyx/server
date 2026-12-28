// Решение по устаревшей карточке: состав опасности сменился, пока человек её смотрел (четвёртое ревью Codex). Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест старая карточка');
  await k.person('duty', ['dispatcher']);
  await k.person('next', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

interface Danger { id: string; version: string; reports: { id: string; taskId: string }[] }
interface Card { id: string; dangersVersion: string; dangerAt: string; dangers: Danger[] }
const card = (task: string): Promise<Card> => k.card(task);
const active = async (task: string) => (await k.dangers(task)).some((d: { state: string }) => d.state === 'active');
/** Опасность, о которой говорит эта заявка. */
const of = async (task: string) => (await card(task)).dangers.find((d) => d.reports.length === 1 && d.reports[0]!.taskId === task)!;
const WHY = 'Проверен только подъезд 5';
const HOW = ['resolve', 'dismiss'] as const;
const end = (c: Card, how: (typeof HOW)[number], dangers = c.dangers.map((d) => d.id)) =>
  k.call('duty', 'POST', `/signals/${c.id}/${how}`, { basis: WHY, dangersVersion: c.dangersVersion, dangers });
const merge = (a: Danger, b: Danger) => k.call('next', 'POST', `/dangers/${a.id}/merge`, { into: b.id, version: a.version, intoVersion: b.version, reason: 'Одна утечка' });
const split = (d: Danger, reports: string[]) => k.call('next', 'POST', `/dangers/${d.id}/split`, { reports, version: d.version, reason: 'Разные утечки' });
/** Обращения из подъездов 1 и 5: первое раньше. */
const two = async () => {
  const h = await k.home();
  const [first, fifth] = [await h.call('Пахнет газом в подъезде 1'), await h.call('Пахнет газом в подъезде 5')];
  await k.run();
  return { h, first, fifth };
};
const refused = async (c: Card, how: (typeof HOW)[number], dangers?: string[]) => {
  const res = await end(c, how, dangers);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('new_danger');
};

describe.skipIf(!url)('старая карточка тревогу не снимает', () => {
  it.each(HOW)('[5-C1] к опасности присоединили более раннюю: %s отклонено, по свежей карточке — можно', async (how) => {
    const { h, first, fifth } = await two();
    const old = await card(fifth);
    expect((await merge((await card(first)).dangers[0]!, old.dangers[0]!)).status).toBe(200);
    const now = await card(fifth);
    // Время последнего упоминания прежнее: по нему подмену не увидеть.
    expect(now.dangerAt).toBe(old.dangerAt);
    await refused(old, how);
    expect(await active(first)).toBe(true);
    expect((await end(now, how)).body.state).toBe('ended');
    await h.done();
  });

  it.each(HOW)('[5-C2] от опасности отделили подъезд, о котором решали: %s не гасит оставшийся', async (how) => {
    const { h, first, fifth } = await two();
    await merge((await card(first)).dangers[0]!, (await card(fifth)).dangers[0]!);
    const old = await card(fifth);
    const d = old.dangers[0]!;
    expect((await split(d, [d.reports.find((r) => r.taskId === fifth)!.id])).status).toBe(200);
    await refused(old, how);
    for (const id of [first, fifth]) expect(await active(id)).toBe(true);
    await h.done();
  });

  it('[5-C3] объединили и тут же разделили: записи уже другие, прежнее решение не подходит', async () => {
    const { h, first, fifth } = await two();
    const old = await card(first);
    await merge(old.dangers[0]!, (await card(fifth)).dangers[0]!);
    const d = (await card(fifth)).dangers[0]!;
    await split(d, [d.reports.find((r) => r.taskId === first)!.id]);
    await refused(old, 'resolve');
    await h.done();
  });

});

describe.skipIf(!url)('что меняет состав, а что нет', () => {
  it('[5-C4] упоминание в ту же миллисекунду, другое место, другой адрес: каждое меняет состав', async () => {
    const { h, fifth } = await two();
    const report = (await card(fifth)).dangers[0]!.reports[0]!.id;
    const other = await k.home('ул. Выдуманная, 78');
    const changes: [string, string, unknown[]][] = [
      ['микросекунда', `update core.dangers d set last_at = d.last_at + interval '1 microsecond' from core.danger_reports r where r.danger_id = d.id and r.id = $1`, [report]],
      ['место', `update core.danger_reports set floor = '3' where id = $1`, [report]],
      ['подъезд в адресе', `update core.tasks set address = jsonb_set(address, '{entrance}', '"5"') where id = $1`, [fifth]],
      ['дом', `update core.tasks set address = jsonb_set(address, '{houseId}', to_jsonb($2::text)) where id = $1`, [fifth, other.id]],
    ];
    for (const [what, sql, values] of changes) {
      const old = await card(fifth);
      await k.sql(sql, values);
      expect((await card(fifth)).dangersVersion, what).not.toBe(old.dangersVersion);
      await refused(old, 'resolve');
    }
    await k.sql(`update core.tasks set address = jsonb_set(address, '{houseId}', to_jsonb($2::text)) where id = $1`, [fifth, h.id]);
    await h.done();
  });

  it('[5-C5] ничего не менялось — карточка не устаревает: ни от проверки по времени, ни от принятия, ни для другого человека', async () => {
    const { h, fifth } = await two();
    const old = await card(fifth);
    await k.run(3);
    await k.call('next', 'POST', `/signals/${old.id}/accept`);
    expect((await k.card(fifth, 'next')).dangersVersion).toBe(old.dangersVersion);
    expect((await end(old, 'resolve')).body.state).toBe('ended');
    expect((await card(fifth)).dangersVersion).toBeNull();
    await h.done();
  });

});

describe.skipIf(!url)('другие решения по той же карточке', () => {
  it('[5-C6] объединить и разделить по старой карточке тоже нельзя', async () => {
    const { h, first, fifth } = await two();
    const [a, b] = [await of(first), await of(fifth)];
    const third = await h.call('Пахнет газом в подъезде 3');
    await k.run();
    expect((await merge(await of(third), await of(first))).status).toBe(200);
    expect((await merge(a, b)).body.code).toBe('new_danger');
    expect((await merge(b, a)).body.code).toBe('new_danger');
    expect((await split(a, [a.reports[0]!.id])).body.code).toBe('new_danger');
    await h.done();
  });

  it('[5-C7] снимают и объединяют одновременно: снято бывает только то, что человек видел', async () => {
    for (let i = 0; i < 6; i += 1) {
      const { h, first, fifth } = await two();
      const [a, b] = [await card(first), await card(fifth)];
      const [joined, over] = await Promise.all([merge(a.dangers[0]!, b.dangers[0]!), end(b, 'resolve')]);
      expect([joined.status, over.status].sort()).toEqual([200, 409]);
      expect(await active(first)).toBe(true);
      await h.done();
    }
  });
});
