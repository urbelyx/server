// Житель не ответил, есть ли опасность (решение владельца 25.12.2026): через две минуты сообщение у диспетчера, тревоги нет, пока её не
// подтвердят. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { Resident } from '../../../testing/resident.ts';
import { runUnfinished } from '../../channel/index.ts';
import { botKit, type BotKit } from './bot-kit.ts';
import type { Kit } from './kit.ts';

let b: BotKit;
let k: Kit;
beforeAll(async () => {
  if (!url) return;
  ({ k } = b = await botKit('Тест вопроса без ответа'));
  await k.call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'pipe_leak', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());

const LINE = 'На вопрос об опасности житель не ответил — проверьте.';
const quiet = (who: Resident, sec: number) =>
  k.sql(`update channel.dialogs set updated_at = now() - make_interval(secs => $3) where org_id = $1 and chat_id = $2`, [k.orgId, who.chat, sec]);
const job = () => runUnfinished(k.t.appPool);
/** Житель написал и две минуты молчит. */
async function silent(text = 'в подвале что-то шипит и капает'): Promise<{ who: Resident; id: string; number: number }> {
  const who = b.someone();
  expect(await who.text(text)).toContain('Есть ли опасность');
  await quiet(who, 125);
  await job();
  const [task] = await who.tasks();
  return { who, id: task.id, number: task.number };
}

describe.skipIf(!url)('две минуты без ответа', () => {
  it('раньше двух минут — ничего; потом одна заявка у диспетчера с отметкой, без тревоги, исполнителя нет', async () => {
    const who = b.someone();
    await who.text('в подвале что-то шипит и капает');
    await quiet(who, 100);
    await job();
    expect(await who.tasks()).toHaveLength(0);
    await quiet(who, 125);
    await Promise.all([job(), job()]);
    await job();
    const tasks = await who.tasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      status: 'new', hazard: null, assigneeId: null, needsAttention: true, attentionReason: 'unknown_topic', serviceId: k.ids.desk,
      address: { houseId: null, text: 'Адрес не подтверждён' }, originalText: 'в подвале что-то шипит и капает',
    });
    expect(tasks[0].description).toContain(LINE);
    expect(await b.live(tasks[0].id)).toEqual([]);
    expect(await k.run(0)).toContain('duty:unclassified');
    expect(await who.read()).toMatch(new RegExp(`№${tasks[0].number}[\\s\\S]*112[\\s\\S]*Есть ли опасность`));
    await b.over(tasks[0].id);
  });

  it('дом известен и вид работ понятен — всё равно сначала к диспетчеру, а не исполнителю', async () => {
    const { id } = await silent('капает кран, Выдуманная 15 кв 7');
    expect(await k.task(id)).toMatchObject({ serviceId: k.ids.desk, assigneeId: null, attentionReason: 'unknown_topic', address: { houseId: k.ids.h15, premise: '7' } });
    await b.over(id);
  });

  it('житель ещё пишет: недоразобранное сначала разбирается, заявка об опасности одна', async () => {
    const who = b.someone();
    await who.text('с потолка течёт вода');
    await who.send({ text: 'минутку' });
    await quiet(who, 125);
    await job();
    expect(await who.tasks()).toHaveLength(0);
    await who.send({ text: 'пахнет газом' });
    await quiet(who, 125);
    await job();
    const tasks = await who.tasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].hazard).toBe('gas');
    await b.over(tasks[0].id);
  });
});

describe.skipIf(!url)('ответ после двух минут — в ту же заявку', () => {
  it('«да» — тревога с сигналом, отметка «не ответил» исчезает', async () => {
    const { who, id, number } = await silent();
    expect(await who.press('hz:yes')).toContain(`№${number}`);
    const [task, ...rest] = await who.tasks();
    expect(rest).toEqual([]);
    expect(task).toMatchObject({ id, hazard: 'reported', residentWaiting: true });
    expect(task.description).not.toContain(LINE);
    expect(task.description).toContain('Житель: есть опасность или ущерб.');
    expect(await b.emergencies()).toContain('duty:emergency');
    expect(await b.live(id)).toMatchObject([{ ended_at: null }]);
    await b.over(id);
  });

  it('«нет» — тревоги нет, диспетчер видит ответ; адрес — туда же, заявка остаётся у диспетчера', async () => {
    const { who, id } = await silent();
    await who.press('hz:no');
    await who.text('Выдуманная 15 кв 7');
    await who.contact();
    expect(await who.tasks()).toHaveLength(1);
    const task = await k.task(id);
    expect(task).toMatchObject({ hazard: null, needsAttention: true, serviceId: k.ids.desk, address: { houseId: k.ids.h15, premise: '7' }, applicantPhone: '+79000000000' });
    expect(task.description).toContain('ответил «нет»');
    expect(task.description).not.toContain(LINE);
    expect(await b.live(id)).toEqual([]);
    // Нажал старую кнопку «Да», когда разговор уже закончен.
    expect(await who.press('hz:yes')).toContain('сообщил в диспетчерскую');
    expect((await k.task(id)).hazard).toBe('reported');
    await b.over(id);
  });

});

describe.skipIf(!url)('слова об опасности после двух минут', () => {
  it('слова об опасности, в том числе по частям, — тревога в той же заявке в том же запросе', async () => {
    for (const [first, then, kind] of [['с потолка течёт вода', 'прямо на щиток', 'electric_water'], ['в подвале что-то шипит', 'пахнет газом', 'gas']] as const) {
      const { who, id } = await silent(first);
      await who.send({ text: then });
      const tasks = await who.tasks();
      expect(tasks, first).toHaveLength(1);
      expect(tasks[0], first).toMatchObject({ id, hazard: kind });
      expect(await b.emergencies(), first).toContain('duty:emergency');
      await b.over(id);
    }
  });

  it('обычная заявка, потом дописал: опасность видна только вместе с первыми словами — тревога', async () => {
    const who = b.someone();
    await who.text('с потолка течёт вода, Выдуманная 15 кв 7');
    await who.finish();
    await who.add({ text: 'прямо на щиток' });
    const [task] = await who.tasks();
    expect(task.hazard).toBe('electric_water');
    await b.over(task.id);
  });

  it('заявку закрыли, а житель ответил «да» — новая заявка с тревогой', async () => {
    const { who, id } = await silent('капает кран, Выдуманная 15');
    await b.over(id);
    await who.press('hz:yes');
    const tasks = await who.tasks();
    expect(tasks).toHaveLength(2);
    expect(tasks[1]).toMatchObject({ hazard: 'reported', address: { houseId: k.ids.h15 } });
    await b.over(tasks[1].id);
  });
});

describe.skipIf(!url)('ответ и проверка молчания в одну секунду', () => {
  it('при любом порядке: одна заявка, «да» не теряется', async () => {
    for (let i = 0; i < 12; i += 1) {
      const who = b.someone();
      await who.text('в подвале что-то шипит и капает');
      await quiet(who, 125);
      await Promise.all([job(), who.send({ kind: 'button', button: 'hz:yes' })]);
      const tasks = await who.tasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].hazard).toBe('reported');
      await b.over(tasks[0].id);
    }
  });

  it('сбой в одном разговоре не задерживает остальных', async () => {
    const [bad, good] = [b.someone(), b.someone()];
    for (const who of [bad, good]) await who.text('в подвале что-то шипит и капает');
    await k.sql(`update channel.dialogs set state = jsonb_set(state, '{draft,options}', 'null') where org_id = $1 and chat_id = $2`, [k.orgId, bad.chat]);
    await quiet(bad, 300);
    await quiet(good, 125);
    await job();
    expect(await bad.tasks()).toHaveLength(0);
    expect(await good.tasks()).toHaveLength(1);
    await b.over((await good.tasks())[0].id);
  });
});
