// Третье ревью Codex и сверх него: что закрывается вместе с отключением. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { Kit } from '../../../testing/outages.ts';
import { Resident } from '../../../testing/resident.ts';

let k: Kit;
let bot = '';
let water: { id: string };
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест уточнения при отключении');
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'no_water', workTypeId: k.ids.wt }] });
  water = await k.outage('lead', [k.place('h1')]);
  await k.sql("update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1", [water.id]);
});
afterAll(async () => k?.close());

const linkAll = async (id: string) => {
  await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [id] });
  return (await k.task(id)).status === 'closed';
};
const added = async (extra: string) => {
  const p = new Resident(k, bot);
  await p.text('Выдуманная 15 кв 3, нет холодной воды');
  await p.finish();
  await p.add({ text: extra });
  return linkAll((await p.tasks())[0].id);
};
const phoned = async (text: string) => linkAll((await k.phone('h1', text)).id);

const LEAVE = [
  'Холодной воды нет, а у соседей вода есть', 'Нет холодной воды, из трубы бежит вода на пол', 'Нет холодной воды, в подвале фонтан из трубы',
  'Нет холодной воды, внизу у соседей всё нормально', 'Нет холодной воды, в подвале лужа', 'Нет холодной воды и сломался унитаз',
  'Нет холодной воды, дверь подъезда не закрывается', 'Холодной воды нет после того как меняли счётчики', 'Нет холодной воды, пол мокрый',
  'Нет холодной воды, в пятой квартире есть', 'Холодной воды нет, гудит труба', 'Холодной воды нет уже неделю',
];
// Слова знакомые, а смысл другой: вода где-то есть.
const ELSEWHERE = [
  'Нет холодной воды, а у соседей вода', 'Холодной воды нет у нас, у всех вода', 'Нет холодной воды в квартире 5, в квартире 6 вода',
  'Нет холодной воды, вода в квартире', 'Нет холодной воды, вода в доме', 'Холодной воды нет, вода по дому',
];
const LINK = ['Нет холодной воды', 'Холодной воды так и нет', 'У соседей тоже нет холодной воды', 'Нет холодной воды во всём доме', 'До сих пор нет холодной воды', 'Спасибо, жду'];
const CALLS = ['НЕТ ХВС', 'нет холодной воды', 'нет хол. воды во всем доме', 'отсутствует холодная вода', 'нет ХВС у соседей тоже'];

describe.skipIf(!url)('только понятное закрывается с отключением', () => {
  it.each([...LEAVE, ...ELSEWHERE])('[3-B1] дописал: %s — сама не закрывается', async (t) => expect(await added(t)).toBe(false));
  it.each(LINK)('[3-B3] дописал: %s — закрывается с отключением', async (t) => expect(await added(t)).toBe(true));
  it.each([...LEAVE, ...ELSEWHERE])('[3-B2] звонок: %s — сама не закрывается', async (t) => expect(await phoned(t)).toBe(false));
  it.each(CALLS)('[3-B3] звонок: %s — закрывается с отключением', async (t) => expect(await phoned(t)).toBe(true));
});
