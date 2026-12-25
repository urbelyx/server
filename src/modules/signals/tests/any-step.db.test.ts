// Опасность, на каком бы месте разговора с ботом её ни назвали (решение владельца 24.12.2026, правила 9 и 10): тревога сразу, прежнее не
// теряется. Здесь же сбои вокруг неё: разговор испорчен, бот лежит, заявку закрыли, адрес правят двое. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { Resident } from '../../../testing/resident.ts';
import { runUnfinished } from '../../channel/index.ts';
import { botKit, type BotKit } from './bot-kit.ts';
import type { Kit } from './kit.ts';

let b: BotKit;
let k: Kit;
beforeAll(async () => {
  if (url) ({ k } = b = await botKit('Тест опасности на любом шаге'));
});
afterAll(async () => k?.close());

/** Поставить разговор на нужное место, как если бы житель до него дошёл. */
async function at(who: Resident, state: object): Promise<void> {
  await who.send({ kind: 'started' });
  await k.sql(`update channel.dialogs set state = $3 where org_id = $1 and chat_id = $2`, [k.orgId, who.chat, JSON.stringify({ seq: 0, draft: null, ...state })]);
}
const h15 = () => ({ houseId: k.ids.h15, text: 'ул. Выдуманная, 15' });
const draft = (more: object = {}) => ({ problem: 'капает кран', kind: 'pipe_leak', house: h15(), options: [], flat: null, common: false, phone: null, noPhone: false, hazard: null, ...more });
const inHour = () => new Date(Date.now() + 3_600_000).toISOString();

describe.skipIf(!url)('правило 9: опасность на любом шаге заявки', () => {
  it('[4-H8] на каждом шаге заявки: тревога в том же запросе, сказанное раньше остаётся в ней', async () => {
    const steps: [string, object][] = [
      ['idle', { step: 'idle' }],
      ['problem', { step: 'problem', draft: draft({ problem: null, kind: null, house: null }) }],
      ['address', { step: 'address', draft: draft({ house: null }) }],
      ['house_choice', { step: 'house_choice', draft: draft({ house: null, options: [h15(), { houseId: k.ids.h17, text: 'ул. Выдуманная, 17' }] }) }],
      ['flat', { step: 'flat', draft: draft() }],
      ['phone', { step: 'phone', draft: draft({ flat: '7' }) }],
      ['hazard', { step: 'hazard', draft: draft({ flat: '7', noPhone: true }) }],
      ['confirm', { step: 'confirm', draft: draft({ flat: '7', noPhone: true, hazard: 'no' }) }],
      ['outage_scale', { step: 'outage_scale', draft: draft({ problem: 'нет воды', kind: 'no_water', outage: { id: '00000000-0000-0000-0000-000000000001', answer: null } }) }],
    ];
    for (const [step, state] of steps) {
      const who = b.someone();
      await at(who, state);
      await who.send({ text: 'в подъезде пахнет газом' });
      const tasks = await who.tasks();
      expect(tasks, step).toHaveLength(1);
      expect(tasks[0], step).toMatchObject({ hazard: 'gas', status: 'new' });
      const { draft: d } = state as { draft?: { problem: string | null; house: object | null } };
      if (d?.problem) expect(tasks[0].originalText, step).toBe(`${d.problem}. в подъезде пахнет газом`);
      expect(tasks[0].address.houseId, step).toBe(d?.house ? k.ids.h15 : null);
      expect(await b.emergencies(), step).toContain('duty:emergency');
      await b.over(tasks[0].id);
    }
  });
});

describe.skipIf(!url)('правило 9: опасность посреди другого разговора', () => {
  it('[4-H8] посреди проверки счёта и передачи показаний', async () => {
    await k.call('admin', 'PATCH', '/settings', { residentAccounts: true, readingsExport: true });
    for (const [step, more] of [['acc_phone', {}], ['acc_number', {}], ['acc_amount', { acc: { number: '1', field: 'accrued' } }], ['acc_reading', { rd: { meterId: k.ids.h15, label: 'ХВС' } }]] as const) {
      const who = b.someone();
      await at(who, { step, ...more });
      await who.send({ text: 'горит щиток' });
      const [task] = await who.tasks();
      expect(task, step).toMatchObject({ hazard: 'fire', originalText: 'горит щиток' });
      expect(await b.emergencies(), step).toContain('duty:emergency');
      await b.over(task.id);
    }
  });

  it('[4-H8] при дополнении и оценке другой заявки, при поиске своего ЖЭУ', async () => {
    for (const [step, closed] of [['note', false], ['note', true], ['rate_comment', true], ['jeu', false]] as const) {
      const who = b.someone();
      await who.text('капает кран, Выдуманная 15 кв 7');
      await who.finish();
      const [old] = await who.tasks();
      if (closed) await b.over(old.id);
      await at(who, { step, seq: 1, talk: { number: old.number, back: 'idle', until: inHour(), ...(closed && step === 'note' ? { closed } : {}) } });
      await who.send({ text: 'пахнет газом' });
      const tasks = await who.tasks();
      // Дополняли открытую — опасность в ней же; прежняя закрыта или речь не о ней — новая заявка.
      const danger = tasks.at(-1)!;
      expect(danger, `${step} ${closed}`).toMatchObject({ hazard: 'gas', status: 'new' });
      expect(tasks, `${step} ${closed}`).toHaveLength(step === 'note' && !closed ? 1 : 2);
      expect(await b.emergencies(), `${step} ${closed}`).toContain('duty:emergency');
      for (const t of tasks) await b.over(t.id);
    }
  });

  it('[4-H11] в черновике один дом, опасность в другом: у неё своя заявка, черновик и его вопрос на месте', async () => {
    const who = b.someone();
    await who.text('капает кран, Выдуманная 15');
    const said = await who.text('а на Выдуманная 17 в подъезде пахнет газом');
    const [danger] = await who.tasks();
    expect(danger).toMatchObject({ hazard: 'gas', address: { houseId: k.ids.h17 } });
    expect(said).toContain(`№${danger.number}`);
    expect(said).toContain('Есть ли опасность');
    expect(await who.press('hz:no')).toContain('кварти');
    await who.text('7');
    await who.finish();
    expect((await who.tasks())[1]).toMatchObject({ hazard: null, address: { houseId: k.ids.h15, premise: '7' }, originalText: 'капает кран' });
    for (const t of await who.tasks()) await b.over(t.id);
  });
});

describe.skipIf(!url)('сбои вокруг тревоги', () => {
  it('[4-H12] состояние разговора испорчено: слова уходят диспетчеру как есть, разговор продолжается с вопроса о месте', async () => {
    for (const state of [{ step: 'address', draft: { problem: 5 } }, { step: 'нет такого', draft: [] }, { step: 'confirm', draft: draft({ options: null, house: null }) }]) {
      const who = b.someone();
      await at(who, state);
      await who.send({ text: 'в подвале пахнет газом' });
      const [task] = await who.tasks();
      expect(task).toMatchObject({ hazard: 'gas', address: { houseId: null } });
      expect(task.originalText).toContain('в подвале пахнет газом');
      expect(await b.emergencies()).toContain('duty:emergency');
      expect(await who.read()).toMatch(/(где|Где)/u);
      await who.text('Выдуманная 15');
      expect((await who.tasks())[0].address).toMatchObject({ houseId: k.ids.h15 });
      await b.over(task.id);
    }
  });

  it('[4-H13] заявку закрыли, пока житель отвечал: адрес — ответ «завершена», опасность — новая заявка со своей тревогой', async () => {
    const who = b.someone();
    await who.text('пахнет газом');
    const [first] = await who.tasks();
    await b.emergencies();
    expect((await k.end(first.id)).status).toBe(200);
    await b.over(first.id);
    expect(await who.text('Выдуманная 15 кв 7, опять пахнет газом')).toMatch(/№\d+/u);
    const tasks = await who.tasks();
    expect(tasks).toHaveLength(2);
    expect(tasks[1]).toMatchObject({ hazard: 'gas', status: 'new', address: { houseId: k.ids.h15 } });
    expect(await b.emergencies()).toContain('duty:emergency');
    await b.over(tasks[1].id);
  });

  it('[4-H14] бот упал сразу после тревоги: адрес, который житель успел прислать, разбирает само ядро', async () => {
    const who = b.someone();
    await who.send({ text: 'пахнет газом' });
    await who.send({ text: 'Выдуманная 15 кв 7' });
    const [{ id }] = await who.tasks();
    const late = (sec: number) => k.sql(`update channel.dialogs set process_after = now() - make_interval(secs => $3) where org_id = $1 and chat_id = $2`, [k.orgId, who.chat, sec]);
    // Работающему боту ядро не мешает: минуты ещё не прошло.
    await late(50);
    await runUnfinished(k.t.appPool);
    expect((await k.task(id)).address).toMatchObject({ houseId: null });
    await late(61);
    await runUnfinished(k.t.appPool);
    expect((await k.task(id)).address).toMatchObject({ houseId: k.ids.h15, premise: '7' });
    // Бот вернулся — ответы его ждали.
    expect(await who.read()).toContain('Если пахнет газом');
    await b.over(id);
  });
});

describe.skipIf(!url)('адрес называют двое сразу', () => {
  it('[4-H10] адрес одновременно называют житель и диспетчер: ничьи слова не пропадают, заявка и сигнал одни', async () => {
    for (let i = 0; i < 6; i += 1) {
      const who = b.someone();
      await who.text('пахнет газом');
      const [{ id, version }] = await who.tasks();
      await b.emergencies();
      await who.send({ text: 'Выдуманная 15 кв 3' });
      const edit = () => k.call('duty', 'PATCH', `/tasks/${id}`, { address: { houseId: k.ids.h17, text: 'ул. Выдуманная, 17' }, expectedVersion: version });
      const [, staff] = await Promise.all([who.read(), edit()]);
      const task = await k.task(id);
      const notes = (await k.sql(`select text from channel.task_messages where task_id = $1`, [id])).rows.map((r) => r.text);
      if (staff.status === 200) {
        // Диспетчер успел первым: его адрес в заявке, слова жителя он прочитает.
        expect(task.address.houseId).toBe(k.ids.h17);
        expect(notes).toEqual(['Адрес: ул. Выдуманная, 15, кв. 3']);
      } else {
        // Житель успел первым: диспетчеру отказ «карточка изменилась», а не затёртый адрес.
        expect(staff.status).toBe(409);
        expect(task.address).toMatchObject({ houseId: k.ids.h15, premise: '3' });
      }
      expect(await who.tasks()).toHaveLength(1);
      await b.emergencies();
      expect((await b.live(id)).filter((s) => s.ended_at === null)).toHaveLength(1);
      await b.over(id);
    }
  });
});
