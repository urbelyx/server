// Тревога сразу (решение владельца 24.12.2026, десять правил): слова об опасности поднимают сигнал в ту же минуту — без адреса, телефона,
// кнопок, помощника (ИИ) и даже без бота, который пришёл бы за ответами. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { Resident } from '../../../testing/resident.ts';
import { runUnfinished } from '../../channel/index.ts';
import { botKit, type BotKit } from './bot-kit.ts';
import type { Kit } from './kit.ts';

let b: BotKit;
let k: Kit;
beforeAll(async () => {
  if (url) ({ k } = b = await botKit('Тест тревоги сразу'));
});
afterAll(async () => k?.close());

describe.skipIf(!url)('правила 1–3: сразу и без вопросов', () => {
  it('[4-H1] бот за ответами не приходил, кнопок никто не нажимал: заявка у диспетчера и сигнал уже есть, бригаду никто не послал', async () => {
    const who = b.someone();
    await who.send({ text: 'в подъезде пахнет газом' });
    const [task] = await who.tasks();
    expect(task).toMatchObject({
      status: 'new', hazard: 'gas', address: { houseId: null, text: 'Адрес не подтверждён' }, assigneeId: null, needsAttention: true, attentionReason: 'no_area',
      originalText: 'в подъезде пахнет газом',
    });
    expect(task.description).toContain('Адрес происшествия житель ещё не назвал.');
    expect(await b.emergencies()).toEqual(['duty:emergency']);
    expect((await k.card(task.id))).toMatchObject({ state: 'open', addressText: 'Адрес не подтверждён', dangers: [{ kind: 'gas' }] });
    // Памятка и вопрос о месте ждут бота в очереди; «Отменить» под ним нет: тревогу этим не снять.
    const said = await who.read();
    expect(said).toContain('Если пахнет газом');
    expect(said).toMatch(new RegExp(`№${task.number}[\\s\\S]*(где|Где)`));
    await b.over(task.id);
  });

  it('[4-H2] житель известен: диспетчеру видны телефон и прежний адрес — как неподтверждённый, служба дома не назначена', async () => {
    const who = b.someone();
    await who.text('капает кран, Выдуманная 15 кв 7');
    await who.contact();
    await who.press('hz:no');
    await who.press('send');
    await b.over((await who.tasks())[0].id);
    await who.send({ text: 'сильно пахнет газом!' });
    const task = (await who.tasks())[1];
    expect(task).toMatchObject({ hazard: 'gas', applicantPhone: '+79000000000', address: { houseId: null, text: 'Адрес не подтверждён' }, serviceId: k.ids.desk });
    expect(task.description).toContain('Известные адреса жителя (не подтверждены): ул. Выдуманная, 15, кв. 7.');
    await b.over(task.id);
  });
});

describe.skipIf(!url)('правило 4: уточнения — в ту же заявку и тот же сигнал', () => {
  it('[4-H3] адрес, квартира и телефон: заявка одна, сигнал один, принявший и начальник дома узнают место', async () => {
    const who = b.someone();
    await who.text('пахнет газом');
    const [{ id }] = await who.tasks();
    await b.emergencies();
    expect((await k.call('duty', 'POST', `/signals/${(await b.live(id))[0]!.id}/accept`)).status).toBe(200);
    expect(await who.text('Выдуманная 15')).toContain('кварти');
    expect(await b.emergencies()).toEqual(['chief:emergency', 'duty:emergency']);
    await who.text('7');
    const last = await who.contact();
    expect(last).not.toContain('Отправить');
    const tasks = await who.tasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ address: { houseId: k.ids.h15, text: 'ул. Выдуманная, 15', premise: '7' }, applicantPhone: '+79000000000', serviceId: k.ids.svc, hazard: 'gas' });
    expect(tasks[0].description).not.toContain('Адрес происшествия');
    expect(await b.live(id)).toMatchObject([{ accepted_by: k.ids.duty, ended_at: null }]);
    expect(await b.emergencies()).toEqual([]);
    // Слова после уточнений — тоже сюда, новой заявки нет.
    await who.text('это в третьем подъезде');
    expect(await who.tasks()).toHaveLength(1);
    await b.over(id);
  });

  it('[4-H3] место уже указал диспетчер: названное жителем читает человек, адрес диспетчера остаётся', async () => {
    const who = b.someone();
    await who.text('пахнет газом');
    const [{ id }] = await who.tasks();
    expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { address: { houseId: k.ids.h17, text: 'ул. Выдуманная, 17' } })).status).toBe(200);
    await who.text('Выдуманная 15 кв 3');
    expect((await k.task(id)).address).toMatchObject({ houseId: k.ids.h17 });
    expect((await k.sql(`select text from channel.task_messages where task_id = $1`, [id])).rows).toEqual([{ text: 'Адрес: ул. Выдуманная, 15, кв. 3' }]);
    await b.over(id);
  });
});

describe.skipIf(!url)('правила 5–7: замолчал, отменил, никто не принял', () => {
  const quiet = (who: Resident, min: number) => k.sql(`update channel.dialogs set updated_at = now() - make_interval(mins => $3) where org_id = $1 and chat_id = $2`, [k.orgId, who.chat, min]);

  it('[4-H4] десять минут молчит — отметка в заявке, сигнал на месте; снова пишет — отметки нет, заявка та же', async () => {
    const who = b.someone();
    await who.text('пахнет газом');
    const [{ id }] = await who.tasks();
    await b.emergencies();
    await quiet(who, 9);
    await runUnfinished(k.t.appPool);
    expect((await k.task(id)).description).not.toContain('Житель не завершил обращение.');
    await quiet(who, 11);
    const { version } = await k.task(id);
    await runUnfinished(k.t.appPool);
    await runUnfinished(k.t.appPool);
    const marked = await k.task(id);
    expect(marked.description.split('Житель не завершил обращение.')).toHaveLength(2);
    // Диспетчер как раз решает по аварии: его карточка от отметки не устаревает.
    expect(marked.version).toBe(version);
    expect(await b.live(id)).toMatchObject([{ ended_at: null }]);
    await who.text('Выдуманная 15');
    expect((await k.task(id))).toMatchObject({ address: { houseId: k.ids.h15 }, description: expect.not.stringContaining('не завершил') });
    await b.over(id);
  });

  it('[4-H5] «Отменить» и «отмена» тревогу не снимают, житель об этом знает; сигнал снимает сотрудник', async () => {
    for (const cancel of [(w: Resident) => w.press('drop'), (w: Resident) => w.text('отмена')]) {
      const who = b.someone();
      await who.text('пахнет газом');
      const [{ id, number }] = await who.tasks();
      await b.emergencies();
      expect(await cancel(who)).toContain(`№${number}`);
      expect(await k.task(id)).toMatchObject({ status: 'new', hazard: 'gas' });
      expect(await b.live(id)).toMatchObject([{ ended_at: null }]);
      expect((await k.end(id, 'dismiss')).status).toBe(200);
      await b.over(id);
    }
  });

  it('[4-H6] никто не принял — подъём по порядку; ответы жителя срок не сдвигают', async () => {
    const who = b.someone();
    await who.text('пахнет газом');
    const [{ id }] = await who.tasks();
    expect(await b.emergencies()).toEqual(['duty:emergency']);
    await who.text('Выдуманная 15 кв 1');
    expect(await b.emergencies(3)).toEqual(['chief:emergency', 'duty:emergency']);
    expect(await b.emergencies(6)).toEqual(['chief:emergency', 'duty:emergency', 'next:emergency']);
    await b.over(id);
  });
});

describe.skipIf(!url)('правило 8: повтор и новое сообщение', () => {
  it('[4-H7] то же событие второй раз — ни заявки, ни упоминания; новое сообщение об опасности — новое упоминание в той же заявке', async () => {
    const who = b.someone();
    const named = async (id: string) => (await k.sql(
      `select count(*)::int as n from audit.journal where object_id = $1 and details ?| array['dangers', 'hazard'] and not details ? 'placed'`, [id])).rows[0].n;
    expect((await who.send({ eventId: 'twice-1', text: 'пахнет газом' })).duplicate).toBe(false);
    expect((await who.send({ eventId: 'twice-1', text: 'пахнет газом' })).duplicate).toBe(true);
    const [{ id }] = await who.tasks();
    expect(await who.tasks()).toHaveLength(1);
    expect(await named(id)).toBe(1);
    await b.emergencies();
    const before = (await k.card(id)).dangersVersion;
    await who.send({ eventId: 'twice-2', text: 'пахнет газом' });
    expect(await who.tasks()).toHaveLength(1);
    expect(await named(id)).toBe(2);
    expect((await k.card(id)).dangersVersion).not.toBe(before);
    await b.over(id);
  });
});
