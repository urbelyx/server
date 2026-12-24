// Один справочник на все входы: каждый вид опасности поднимает тревогу из СТЭК, бота, панели, записи исполнителя и слов вдогонку;
// опасность складывается из нескольких сообщений одного обращения. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { HazardKind } from '../../hazard/index.ts';
import { DANGEROUS } from '../../../testing/danger-phrases.ts';
import { botKit, type BotKit } from './bot-kit.ts';

let b: BotKit;
beforeAll(async () => {
  if (url) b = await botKit('Тест каждый вид');
});
afterAll(async () => b?.k.close());

const KINDS = (Object.entries(DANGEROUS) as [HazardKind, string[]][]).map(([kind, list]) => [kind, list[0]!] as const);
const opened = async (id: string): Promise<string[]> => (await b.k.sql(
  `select d.kind from core.dangers d join core.danger_reports r on r.danger_id = d.id where r.task_id = $1 and d.ended_at is null and r.left_at is null`, [id])).rows.map((r) => r.kind);
const plain = async (text = 'Мигает лампа') => {
  const h = await b.k.home();
  return { id: await h.call(text), done: h.done };
};
/** Работник пишет промежуточную запись к своей заявке. */
const note = async (id: string, text: string) => {
  if ((await b.k.task(id)).status === 'new') {
    expect((await b.k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: b.k.ids.worker })).status).toBe(200);
  }
  const r = await b.k.call('worker', 'POST', `/tasks/${id}/notes`, { text });
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
};

describe.skipIf(!url)('каждый вид через каждый вход', () => {
  it.each(KINDS)('[4-H9] %s: «%s»', async (kind, text) => {
    const call = await plain(text);
    expect(await opened(call.id)).toContain(kind);
    const created = await b.k.call('duty', 'POST', '/tasks', { workTypeId: b.k.ids.wt, title: 'Обращение', description: text, address: { text: 'ул. Выдуманная, 500' } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(await opened(created.body.id)).toContain(kind);
    const later = await plain();
    await note(later.id, text);
    expect(await opened(later.id)).toContain(kind);
    const p = b.someone();
    await p.text(text);
    const [mine] = await p.tasks();
    expect(await opened(mine.id)).toContain(kind);
    expect((await b.emergencies()).length).toBeGreaterThan(0);
    for (const id of [created.body.id, mine.id]) await b.over(id);
    await call.done();
    await later.done();
  }, 20_000);
});

describe.skipIf(!url)('опасность из нескольких сообщений одного обращения', () => {
  it('[4-J1] житель пишет по частям: «опять течёт», «в подъезде», «прямо на щиток» — тревога на третьем сообщении', async () => {
    const p = b.someone();
    await p.text('У нас опять течёт');
    await p.text('В подъезде');
    expect(await p.tasks()).toHaveLength(0);
    await p.text('Прямо на электрический щиток');
    const [t] = await p.tasks();
    expect(await opened(t.id)).toContain('electric_water');
    await b.over(t.id);
  });

  it('[4-J2] запись звонка и запись сотрудника складываются; одно и то же второй раз тревогу не добавляет', async () => {
    const t = await plain('С потолка течёт');
    expect(await opened(t.id)).toEqual([]);
    await note(t.id, 'Дошло до электрощитка');
    expect(await opened(t.id)).toEqual(['electric_water']);
    await note(t.id, 'Мастер выехал');
    expect(await opened(t.id)).toEqual(['electric_water']);
    await t.done();
  });

  it('[4-J3] вчерашняя протечка и сегодняшний щиток не складываются, разные заявки — тоже', async () => {
    const [old, one, two] = [await plain('С потолка течёт'), await plain('С потолка течёт'), await plain('Мигает лампа')];
    await b.k.sql(`update core.tasks set received_at = now() - interval '1 day' where id = $1`, [old.id]);
    await note(old.id, 'Закрыли щиток на ключ');
    await note(two.id, 'Осмотрели щиток');
    for (const t of [old, one, two]) {
      expect(await opened(t.id)).toEqual([]);
      await t.done();
    }
  });
});
