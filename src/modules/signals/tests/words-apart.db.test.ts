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
