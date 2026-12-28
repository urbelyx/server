// «Газом не пахнет», «запах газа устранили»: об опасности говорят, что её нет. Ответ один для всех входов. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/outages.ts';
import { Resident } from '../../../testing/resident.ts';

let k: Kit;
let bot = '';
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест 4-Г');
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
});
afterAll(async () => k?.close());

const hazardOf = async (id: string) => (await k.sql(`select hazard from core.tasks where id = $1`, [id])).rows[0].hazard as string | null;
/** Заявка через бота: опасную он может завести и раньше, чем житель ответит на все вопросы. */
async function viaBot(text: string): Promise<{ who: Resident; id: string; said: string }> {
  const who = new Resident(k, bot);
  const said = await who.text(`${text}. Выдуманная 15 кв 5`);
  if (!(await who.tasks()).length) await who.finish();
  return { who, id: (await who.tasks())[0].id, said };
}
const manual = async (description: string) =>
  (await k.ok('disp', 'POST', '/tasks', { workTypeId: k.ids.wt, title: 'Двери', description, address: { houseId: k.ids.h3, text: 'ул. Выдуманная, 17' } })).id as string;

const INPUTS: [string, (text: string) => Promise<string>][] = [
  ['бот MAX', async (text) => (await viaBot(text)).id],
  ['звонок СТЭК', async (text) => (await k.phone('h2', text, { topicText: 'Прочее', topicCode: 'ПРОЧ' })).id],
  ['заявка диспетчера', manual],
  ['дополнение жителя', async (text) => {
    const { who, id } = await viaBot('Скрипит дверь');
    await who.add({ text });
    return id;
  }],
  ['правка описания', async (text) => {
    const id = await manual('Скрипит дверь');
    await k.ok('disp', 'PATCH', `/tasks/${id}`, { description: `Скрипит дверь. ${text}` });
    return id;
  }],
];

describe.skipIf(!url)('слова о том, что опасности нет', () => {
  it.each(INPUTS)('[4-G4] %s: «нет» и «устранили» тревоги не поднимают, «устранили, но опять» и сомнение поднимают', async (_name, enter) => {
    const heard: Record<string, string | null> = {};
    const over = ['Газом не пахнет, просто дверь скрипит', 'Запаха газа нет, конфорка плохо зажигается', 'Запах газа устранили, дверь скрипит'];
    const now = ['Пахнет газом в подъезде', 'Запах газа устранили, но опять пахнет', 'Запах газа вроде устранили'];
    for (const text of [...over, ...now]) heard[text] = await hazardOf(await enter(text));
    expect(heard).toEqual(Object.fromEntries([...over.map((t) => [t, null]), ...now.map((t) => [t, 'gas'])]));
  });

  it('[4-G5] заявка завершена, житель пишет «запах газа устранили, спасибо»: ни новой заявки, ни памятки про газ', async () => {
    const { who, id } = await viaBot('Скрипит дверь');
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [id]);
    expect(await who.add({ text: 'Запах газа устранили, спасибо' })).not.toContain('Если пахнет газом');
    await who.press('rate:1:2');
    await who.text('Запах газа устранили, ехали два часа');
    expect(await who.tasks()).toHaveLength(1);
  });

  it('[4-G5] завершена, а житель пишет «пахнет газом»: новая заявка с опасностью и памятка', async () => {
    const { who, id } = await viaBot('Скрипит дверь');
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [id]);
    expect(await who.add({ text: 'В подъезде пахнет газом' })).toContain('Если пахнет газом');
    expect((await who.tasks()).map((t: { hazard: string | null }) => t.hazard)).toEqual([null, 'gas']);
  });
});
