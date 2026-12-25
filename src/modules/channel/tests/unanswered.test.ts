// Ранний вопрос об опасности и молчание после него (решение владельца 25.12.2026) — без базы, на выдуманных данных.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { withoutAnswer } from '../service/unanswered.ts';
import { emptyState, type DialogState, type Hint, type Input, type Outcome, type Resident } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const nobody: Resident = { phone: null, lastAddress: null };
const say = (ports: Fake, state: DialogState, s: string, hint: Hint | null = null): Promise<Outcome> => {
  const input: Input = s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s, hint };
  return handle(ports, state, nobody, input);
};
async function talk(ports: Fake, steps: string[], from: DialogState = emptyState()): Promise<Outcome> {
  let last: Outcome = { state: from, replies: [] };
  for (const s of steps) last = await say(ports, last.state, s);
  return last;
}
const textOf = (o: Outcome) => o.replies.map((r) => r.text).join('\n');
/** Житель написал и замолчал: сообщение ушло диспетчеру. */
async function silent(ports: Fake, steps = ['в подвале что-то шипит и капает']): Promise<DialogState> {
  return (await withoutAnswer(ports, (await talk(ports, steps)).state, nobody)).state;
}

describe('вопрос об опасности — первым, если слова настораживают', () => {
  it('до адреса, квартиры и телефона; после «нет» разговор идёт как обычно', async () => {
    const p = fakePorts();
    const o = await talk(p, ['в подвале что-то капает']);
    expect(o.state).toMatchObject({ step: 'hazard', draft: { asked: true } });
    const next = await talk(p, ['[hz:no]'], o.state);
    expect(next.state.step).toBe('address');
    expect(next.state.draft?.asked).toBeUndefined();
  });

  it('ничего тревожного — вопрос на прежнем месте, лишнего не спрашиваем', async () => {
    expect((await talk(fakePorts(), ['нет горячей воды'])).state).toMatchObject({ step: 'address', draft: { asked: undefined } });
    expect((await talk(fakePorts(), ['грязно в подъезде'])).state.step).toBe('address');
  });

  it('«да» — тревога сразу, адреса ещё нет', async () => {
    const p = fakePorts();
    const o = await talk(p, ['в подвале что-то капает', 'да']);
    expect(p.submitted).toMatchObject([{ draft: { hazard: 'yes', house: null } }]);
    expect(o.state.step).toBe('address');
  });

  it('«нет», а следом новое тревожное — спросим ещё раз', async () => {
    const o = await talk(fakePorts(), ['в подвале что-то капает', '[hz:no]', 'Выдуманная 15, и ещё крышку люка сломали']);
    expect(o.state).toMatchObject({ step: 'hazard', draft: { hazard: null, house: { houseId: 'h1' } } });
  });

  it('действует отключение — сначала ответ об опасности, потом об отключении', async () => {
    const p = fakePorts();
    p.off = { id: 'o1', resource: 'hot_water', planned: true, reason: 'Ремонт', until: null, overdue: false, part: false };
    const o = await talk(p, ['нет горячей воды и что-то шипит, Выдуманная 15']);
    expect(o.state.step).toBe('hazard');
    expect((await talk(p, ['[hz:no]'], o.state)).state.step).toBe('outage_scale');
  });
});

describe('две минуты без ответа: заявка у диспетчера, вопрос остаётся', () => {
  it('уходит одна заявка с тем, что известно; тревоги в ней нет, вопрос повторён', async () => {
    const p = fakePorts();
    const out = await withoutAnswer(p, (await talk(p, ['в подвале что-то капает'])).state, nobody);
    expect(p.submitted).toMatchObject([{ draft: { noAnswer: true, hazard: null, house: null } }]);
    expect(textOf(out)).toMatch(/№1[\s\S]*112[\s\S]*Есть ли опасность/u);
    expect(out.state).toMatchObject({ step: 'hazard', draft: { number: 1 } });
  });

  it.each(['[hz:yes]', 'да'])('ответил %s — тревога в той же заявке', async (yes) => {
    const p = fakePorts();
    const o = await talk(p, [yes], await silent(p));
    expect(p.submitted).toHaveLength(1);
    expect(p.clarified).toMatchObject([{ number: 1, hazard: 'yes', back: true }]);
    expect(textOf(o)).toContain('Об опасности уже сообщил в диспетчерскую, заявка №1');
    expect(o.state.step).toBe('address');
  });

  it('«нет» — передано, дальше адрес, квартира и телефон в ту же заявку; второй заявки нет', async () => {
    const p = fakePorts();
    const o = await talk(p, ['[hz:no]', 'Выдуманная 15 кв 7', '[nophone]'], await silent(p));
    expect(p.clarified).toMatchObject([{ hazard: 'no' }, { house: { houseId: 'h1' }, flat: '7' }]);
    expect(p.submitted).toHaveLength(1);
    expect(o.state).toMatchObject({ step: 'idle', draft: null });
  });

  it('старая кнопка «Да» после «нет» и после конца разговора — тревога, а не меню', async () => {
    const p = fakePorts();
    const s = await silent(p);
    expect(textOf(await talk(p, ['[hz:no]', '[hz:yes]'], s))).toContain('сообщил в диспетчерскую');
    const done = await talk(p, ['[hz:no]', 'Выдуманная 15 кв 7', '[nophone]', '[hz:yes]'], s);
    expect(textOf(done)).toContain('сообщил в диспетчерскую');
    expect(p.added).toMatchObject([{ number: 1, danger: 'resident' }]);
  });
});

describe('две минуты без ответа: житель пишет дальше', () => {
  it('новые слова вместе с прежними — опасность: тревога в той же заявке', async () => {
    const p = fakePorts();
    await talk(p, ['прямо на щиток'], await silent(p, ['с потолка течёт вода']));
    expect(p.submitted).toHaveLength(1);
    expect(p.clarified).toMatchObject([{ number: 1, hazard: 'yes', said: 'прямо на щиток' }]);
  });

  it('опасность в новых словах увидел только помощник (ИИ) — тревога в той же заявке с пометкой', async () => {
    const p = fakePorts();
    const hint: Hint = { intent: 'problem', problem: null, hazard: true, reference: null, confidence: 0.9 };
    await say(p, await silent(p), 'и стена поехала куда-то вбок', hint);
    expect(p.submitted).toHaveLength(1);
    expect(p.clarified).toMatchObject([{ hazard: 'yes', byAi: true }]);
  });

  it('назвал адрес, а не ответ — адрес передан, вопрос остаётся', async () => {
    const p = fakePorts();
    const o = await talk(p, ['Выдуманная 15'], await silent(p));
    expect(p.clarified).toMatchObject([{ house: { houseId: 'h1' } }]);
    expect(o.state.step).toBe('hazard');
  });

  it('заявку тем временем закрыли, а житель ответил «да» — новая с тревогой', async () => {
    const p = fakePorts();
    const s = await silent(p);
    p.requests[0]!.status = 'closed';
    p.requests[0]!.addressText = 'ул. Выдуманная, 15';
    await talk(p, ['[hz:yes]'], s);
    expect(p.submitted).toHaveLength(2);
    expect(p.submitted[1]!.draft).toMatchObject({ hazard: 'yes', house: { houseId: 'h1' } });
  });

  it('«отмена» — заявка остаётся у диспетчера, тревогой её не называем', async () => {
    const p = fakePorts();
    const said = textOf(await talk(p, ['отмена'], await silent(p)));
    expect(said).toContain('Заявка №1 уже у диспетчера');
    expect(said).not.toContain('об опасности');
  });
});
