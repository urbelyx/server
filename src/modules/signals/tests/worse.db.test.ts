// Стало хуже, повторяют или принявший ушёл: кого зовут и когда (решения владельца 24.12.2026). Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { url } from '../../../testing/db.ts';
import { dangerSaid } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест ухудшение');
  await k.person('duty', ['dispatcher']);
  await k.person('next', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const BOTH = ['chief:emergency', 'duty:emergency'];
const say = async (id: string, text: string) => expect((await k.call('worker', 'POST', `/tasks/${id}/notes`, { text })).status).toBeLessThan(300);
/** Заявка у работника, о ней прошёл сигнал, диспетчер его принял. */
const accepted = async (words = 'Пахнет газом в подвале') => {
  const h = await k.home();
  const id = await h.call(words);
  await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
  await k.run();
  const { id: signal } = await k.card(id);
  expect((await k.call('duty', 'POST', `/signals/${signal}/accept`)).status).toBe(200);
  await k.run();
  return { h, id, signal };
};
const row = async (signal: string) => (await k.sql(`select step, next_at, accepted_by, ended_at from core.signals where id = $1`, [signal])).rows[0];

describe.skipIf(!url)('стало хуже — зовём сразу всех, хотя сигнал уже принят', () => {
  it.each([
    ['сильнее', 'В подвале пахнет газом всё сильнее'], ['уже горит', 'Пахнет газом, уже горит'], ['люди', 'Пахнет газом, человек без сознания'],
    ['другое место', 'Пахнет газом ещё и в 5 подъезде'], ['новый вид', 'Прорвало трубу, хлещет кипяток'],
  ])('[4-W1] %s', async (_, words) => {
    const { h, id } = await accepted();
    await say(id, words);
    expect(await k.emergencies()).toEqual(BOTH);
    expect((await k.card(id)).state).toBe('open');
    expect(await k.emergencies()).toEqual([]);
    await h.done();
  });

  it('[4-W1] то же место, те же слова — знает только принявший, приём остаётся', async () => {
    const { h, id, signal } = await accepted();
    await say(id, 'В подвале пахнет газом');
    expect(await k.emergencies()).toEqual(['duty:emergency']);
    expect(k.sent[0]!.data.title).toMatch(/^Есть новое: Похоже на аварию/u);
    expect(await row(signal)).toMatchObject({ accepted_by: k.ids.duty, ended_at: null });
    await h.done();
  });

  it('[4-W1] сигнал ещё не приняли, а стало хуже: зовём сразу, но следующая ступень — в прежний срок', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом');
    expect(await k.emergencies()).toEqual(BOTH);
    const { id: signal } = await k.card(id);
    const { next_at: due } = await row(signal);
    const edit = await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Пахнет газом. Запах стал сильнее, пахнет газом' });
    expect(edit.status).toBe(200);
    expect(await k.emergencies(3)).toEqual(BOTH);
    expect((await row(signal)).next_at).toEqual(due);
    expect(await k.emergencies(6)).toContain('next:emergency');
    await h.done();
  });
});

describe.skipIf(!url)('повтор это или новость (четвёртое ревью Codex)', () => {
  it.each([
    'В подвале пахнет газом, концентрация выросла в три раза', 'В подвале пахнет газом, слесарь перестал дышать', 'В подвале пахнет газом, еле дышим',
    'В подвале пахнет газом, запах теперь резче', 'В подвале пахнет газом, кошка умерла',
    // Саму опасность не назвали.
    'Слесарь перестал дышать', 'Ребенку плохо', 'Запах стал резче', 'Дышать нечем',
  ])('[5-W1] «%s»: зовём всех', async (words) => {
    const { h, id } = await accepted();
    await say(id, words);
    expect(await k.emergencies()).toEqual(BOTH);
    expect((await k.card(id)).state).toBe('open');
    await h.done();
  });

  it.each(['Осмотрел подвал, запах газа есть, жду газовую службу', 'Приехал на место, в подвале пахнет газом', 'Запах газа слабый'])(
    '[5-W2] «%s»: простой повтор, знает только принявший', async (words) => {
      const { h, id } = await accepted();
      await say(id, words);
      expect(await k.emergencies()).toEqual(['duty:emergency']);
      expect((await k.card(id)).state).toBe('accepted');
      await h.done();
    });

  it('[5-W2] о ходе работ без слов об опасности никого не зовём', async () => {
    const { h, id } = await accepted();
    for (const words of ['Ключ у соседки', 'Скорее всего закончу завтра', 'Пострадавших нет']) await say(id, words);
    expect(await k.emergencies()).toEqual([]);
    await h.done();
  });

});

describe.skipIf(!url)('новость слышна из любого места', () => {
  it('[5-W3] от жителя и правкой описания', async () => {
    const ways: ((id: string) => Promise<unknown>)[] = [
      (id) => withOrg(k.t.appPool, k.orgId, (db) => dangerSaid(db, id, 'Нам дышать нечем')),
      (id) => k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Пахнет газом в подвале, слесарь перестал дышать' }),
      (id) => k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Пахнет газом в подвале. Слесарь перестал дышать' }),
    ];
    for (const way of ways) {
      const { h, id } = await accepted();
      await way(id);
      expect(await k.emergencies()).toEqual(BOTH);
      await h.done();
    }
  });

  it('[5-W4] то же сообщение второй раз — уже не новость', async () => {
    const { h, id } = await accepted();
    await say(id, 'В подвале пахнет газом, концентрат разлили');
    expect(await k.emergencies()).toEqual(BOTH);
    const { id: signal } = await k.card(id);
    await k.call('duty', 'POST', `/signals/${signal}/accept`);
    await k.run();
    await say(id, 'В подвале пахнет газом, концентрат разлили');
    expect(await k.emergencies()).toEqual(['duty:emergency']);
    await h.done();
  });
});

describe.skipIf(!url)('повторы срок не отодвигают', () => {
  it('[4-W2] на повтор 15 минут никто не ответил делом — снова зовём; третий и четвёртый повтор срок не продлевают', async () => {
    const { h, id, signal } = await accepted();
    await k.call('worker', 'POST', `/tasks/${id}/start`);
    const other = await accepted();
    await k.call('worker', 'POST', `/tasks/${other.id}/start`);
    // Житель пишет о том же: слова сотрудника сами были бы ответом делом.
    const repeat = () => withOrg(k.t.appPool, k.orgId, (db) => dangerSaid(db, id, 'В подвале пахнет газом'));
    await repeat();
    expect(await k.emergencies()).toEqual(['duty:emergency']);
    await repeat();
    expect(await k.emergencies(10)).toEqual(['duty:emergency']);
    await repeat();
    expect(await k.emergencies(14)).toEqual(['duty:emergency']);
    expect((await row(signal)).accepted_by).toBe(k.ids.duty);
    // Через 15 минут от первого повтора зовём всех; рядом такая же авария без повторов: работа идёт, её не трогаем.
    expect(await k.emergencies(16)).toContain('chief:emergency');
    expect((await row(signal)).accepted_by).toBeNull();
    expect((await row(other.signal)).accepted_by).toBe(k.ids.duty);
    for (const x of [h, other.h]) await x.done();
  });
});

describe.skipIf(!url)('принявший недоступен — ответственность переходит сразу', () => {
  const lost = {
    'отключили': () => k.call('admin', 'PATCH', `/people/${k.ids.duty}`, { active: false, reason: 'приказ' }),
    'отметили отсутствующим': () => k.absent('duty'),
    'смена кончилась': () => k.sql(`update core.duty_shifts set ends_at = now() - interval '1 second' where person_id = $1`, [k.ids.duty]),
  };
  const back = async () => {
    await k.call('admin', 'PATCH', `/people/${k.ids.duty}`, { active: true, reason: 'приказ' });
    await k.t.api.signIn('duty');
    await k.back('duty');
    await k.sql(`update core.duty_shifts set ends_at = now() + interval '10 hours' where person_id = $1`, [k.ids.duty]);
  };
  it.each(Object.keys(lost) as (keyof typeof lost)[])('[4-W3] %s: следующая же проверка зовёт остальных', async (why) => {
    const { h, id, signal } = await accepted();
    await lost[why]();
    const told = await k.emergencies();
    expect(told).toContain('chief:emergency');
    expect(await row(signal)).toMatchObject({ accepted_by: null, ended_at: null });
    expect(k.sent.find((s) => s.who === 'chief')!.data.title).toMatch(/^Передано со смены/u);
    await back();
    await k.end(id, 'resolve', {}, 'chief');
    await h.done();
  });
});

describe.skipIf(!url)('дело движется по каждой опасности отдельно', () => {
  it('[4-W4] по одной заявке работают, о другой забыли — через время контроля зовём снова', async () => {
    const h = await k.home();
    const [a, b] = [await h.call('Пахнет газом в подвале'), await h.call('В подвале пахнет газом')];
    const lift = await h.call('Прорвало трубу, хлещет кипяток');
    await k.run();
    await k.run();
    const c = await k.card(a);
    expect((await k.card(lift)).id).toBe(c.id);
    expect((await k.card(b)).id).toBe(c.id);
    expect((await k.call('duty', 'POST', `/signals/${c.id}/accept`)).status).toBe(200);
    await k.call('chief', 'POST', `/tasks/${a}/assign`, { assigneeId: k.ids.worker });
    await k.call('worker', 'POST', `/tasks/${a}/start`);
    expect(await k.emergencies(16)).toContain('chief:emergency');
    await h.done();
  });
});
