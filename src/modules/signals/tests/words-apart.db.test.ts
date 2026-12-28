// Опасность видна только вместе с прежними словами о той же заявке, а между ними в базе стоят строки программы, записи сотрудников и
// ответы. Тревога поднимается, как если бы человек написал всё одной фразой. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { Resident } from '../../../testing/resident.ts';
import { botKit, type BotKit } from './bot-kit.ts';
import type { Kit } from './kit.ts';

let b: BotKit;
let k: Kit;
beforeAll(async () => {
  if (!url) return;
  ({ k } = b = await botKit('Тест слов порознь'));
  await k.call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'roof_leak', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());

/** Обычная заявка о протечке: опасности в ней ещё не видно. */
async function leak(): Promise<{ who: Resident; id: string }> {
  const who = b.someone();
  await who.text('с потолка течёт вода, Выдуманная 15 кв 7');
  await who.finish();
  const [task] = await who.tasks();
  expect(task.hazard).toBeNull();
  await b.emergencies();
  return { who, id: task.id };
}
const alarmed = async (id: string) => {
  expect((await k.task(id)).hazard).toBe('electric_water');
  expect(await b.emergencies()).toContain('duty:emergency');
  await b.over(id);
};

describe.skipIf(!url)('слова жителя, дописанные к заявке', () => {
  it('[6-4] обычная заявка, потом дописал: опасность видна только вместе с первыми словами — тревога', async () => {
    const { who, id } = await leak();
    await who.add({ text: 'прямо на щиток' });
    await alarmed(id);
  });

  it('[6-4] между его словами — запись мастера', async () => {
    const { who, id } = await leak();
    expect((await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker })).status).toBe(200);
    expect((await k.call('worker', 'POST', `/tasks/${id}/notes`, { text: 'Мастер выехал, будет через час' })).status).toBeLessThan(300);
    await who.add({ text: 'прямо на щиток' });
    await alarmed(id);
  });

  it('[6-4] между его словами — длинное сообщение о другом', async () => {
    const { who, id } = await leak();
    await who.add({ text: 'я сегодня дома до семи вечера, звоните в домофон, собака не кусается, проходите сразу' });
    await who.add({ text: 'прямо на щиток' });
    await alarmed(id);
  });
});

describe.skipIf(!url)('первые слова заявки не теряются', () => {
  const chatter = (n: number) => `домофон работает с перерывами, буду дома после ${n} часов`;

  it('[7-7] между первыми словами и уточнением десять сообщений о другом — тревога', async () => {
    const { who, id } = await leak();
    for (let i = 0; i < 10; i += 1) await who.add({ text: chatter(i + 8) });
    await who.add({ text: 'теперь прямо на щиток' });
    await alarmed(id);
  });

  it('[7-7] заявке уже неделя, житель дописал к ней — тревога', async () => {
    const { who, id } = await leak();
    await k.sql(`update core.tasks set received_at = now() - interval '7 days' where id = $1`, [id]);
    await who.add({ text: 'теперь прямо на щиток' });
    await alarmed(id);
  });
});

describe.skipIf(!url)('слова, дописанные к закончившейся заявке', () => {
  /** Новая заявка жителя об опасности, кроме прежней. */
  const fresh = async (who: Resident, old: string) => (await who.tasks()).filter((t: { id: string }) => t.id !== old);

  it.each([['закрыта', 'closed', '1 hour'], ['закрыта две недели назад', 'closed', '14 days'], ['отменена', 'cancelled', '1 hour']])(
    '[7-8] %s: опасность видна только вместе с её текстом — новая заявка и тревога', async (_what, status, ago) => {
      const { who, id } = await leak();
      await k.sql(`update core.tasks set status = $2, closed_at = now(), received_at = now() - $3::interval where id = $1`, [id, status, ago]);
      await who.add({ text: 'прямо на щиток' });
      const [next, ...more] = await fresh(who, id);
      expect([more, next.description]).toEqual([[], expect.stringContaining(`К заявке №${(await k.task(id)).number}: прямо на щиток`)]);
      expect(await b.emergencies()).toContain('duty:emergency');
      await b.over(next.id);
    });

  it('[7-8] так же с отзывом после оценки', async () => {
    const { who, id } = await leak();
    await b.over(id);
    await who.press(`rate:${(await k.task(id)).number}:2`);
    await who.text('прямо на щиток');
    const [next, ...more] = await fresh(who, id);
    expect([more, next.description]).toEqual([[], expect.stringContaining('прямо на щиток')]);
    expect(await b.emergencies()).toContain('duty:emergency');
    await b.over(next.id);
  });

  it.each(['спасибо, всё починили', 'опять течёт', 'когда придёте красить потолок?'])('[7-9] «%s» — не тревога', async (text) => {
    const { who, id } = await leak();
    await b.over(id);
    await who.add({ text });
    expect(await fresh(who, id)).toEqual([]);
    expect(await b.emergencies()).toEqual([]);
  });

  it('[7-8] то же пишет исполнитель к сданной и закрытой заявке: запись принята, опасность в новой заявке', async () => {
    const { id } = await leak();
    expect((await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker })).status).toBe(200);
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [id]);
    expect((await k.call('worker', 'POST', `/tasks/${id}/notes`, { text: 'попало прямо на щиток' })).status).toBeLessThan(300);
    expect(await b.emergencies()).toContain('duty:emergency');
  });
});
