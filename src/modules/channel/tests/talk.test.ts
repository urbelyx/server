// Разговор после подачи заявки: дополнить, ответить сотруднику, фото, связаться, оценка, «моё ЖЭУ», часы приёма.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { statusNotice } from '../service/replies.ts';
import { emptyState, type DialogState, type Input, type Outcome, type Resident } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const nobody: Resident = { phone: null, lastAddress: null };
const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const past = () => new Date(Date.now() - 1000).toISOString();
const req = (number: number, status = 'in_progress') => ({ number, title: 'Течь', status, addressText: 'ул. Выдуманная, 15' });

function withRequests(...items: ReturnType<typeof req>[]): Fake {
  const p = fakePorts();
  p.requests.push(...items);
  return p;
}
const photo = (id: string, text = ''): Input => ({ kind: 'text', text, photos: [id] });
async function talk(ports: Fake, steps: (string | Input)[], state: DialogState = emptyState(), resident = nobody): Promise<Outcome> {
  let last: Outcome = { state, replies: [] };
  for (const s of steps) {
    const input: Input = typeof s !== 'string' ? s : s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s };
    last = await handle(ports, last.state, resident, input);
  }
  return last;
}
const actions = (o: Outcome) => o.replies.flatMap((r) => r.buttons.flat().map((b) => b.action ?? b.kind));
const textOf = (o: Outcome) => o.replies.map((r) => r.text).join('\n');
const asked = (number = 1, until = soon()): DialogState => ({ ...emptyState(), ask: { number, until } });

describe('дополнить заявку', () => {
  it('кнопка «Дополнить» → следующее сообщение целиком уходит в заявку, даже если похоже на новую беду', async () => {
    const p = withRequests(req(1));
    const o = await talk(p, ['[my]', '[add:1]', 'теперь течёт сильнее']);
    expect(p.added).toEqual([{ number: 1, kind: 'message', text: 'теперь течёт сильнее', photos: [] }]);
    expect(textOf(o)).toContain('Добавил к заявке №1');
    expect(o.state).toMatchObject({ step: 'idle', draft: null });
  });

  it('«отмена» и другая кнопка выходят из дополнения, ничего не добавив', async () => {
    const p = withRequests(req(1));
    expect(textOf(await talk(p, ['[add:1]', 'отмена']))).toContain('ничего не добавлено');
    expect((await talk(p, ['[add:1]', '[menu]'])).state.step).toBe('idle');
    expect(p.added).toHaveLength(0);
  });

  it('черновик новой заявки дополнение не теряет', async () => {
    const p = withRequests(req(1));
    const o = await talk(p, ['течёт батарея', '[add:1]', 'код домофона 34']);
    expect(o.state).toMatchObject({ step: 'hazard', draft: { problem: 'течёт батарея' } });
    expect(actions(o)).toContain('resume');
    expect(p.added[0]!.text).toBe('код домофона 34');
  });

  it('словами: с номером — сразу, «дополнить заявку» — вопрос; чужой номер и вопрос не добавляются', async () => {
    const p = withRequests(req(12), req(13));
    await talk(p, ['к заявке 12 код домофона 34']);
    expect(p.added).toEqual([{ number: 12, kind: 'message', text: 'к заявке 12 код домофона 34', photos: [] }]);
    expect(actions(await talk(p, ['дополнить заявку']))).toEqual(['add:12', 'add:13', 'menu']);
    await talk(p, ['к заявке 99 код домофона 34']);
    await talk(p, ['по заявке 12 когда придут?']);
    expect(p.added).toHaveLength(1);
  });

  it('завершённая заявка не дополняется; брошенный шаг через час забывается', async () => {
    const p = withRequests(req(1, 'closed'));
    expect(textOf(await talk(p, ['[add:1]']))).toContain('уже завершена');
    const stale: DialogState = { ...emptyState(), step: 'note', talk: { number: 1, back: 'idle', until: past() } };
    expect((await talk(p, ['течёт батарея'], stale)).state.draft?.problem).toBe('течёт батарея');
  });
});

describe('ответ на вопрос сотрудника', () => {
  it('обычный текст уходит в заявку', async () => {
    const p = withRequests(req(1));
    await talk(p, ['дома после шести, квартира 7'], asked());
    expect(p.added[0]).toMatchObject({ number: 1, text: 'дома после шести, квартира 7' });
  });

  it('новая беда с адресом — новая заявка; «спасибо» и «меню» — как всегда; срок вышел — обычный разбор', async () => {
    const p = withRequests(req(1));
    expect((await talk(p, ['Примерный 11 искрит розетка'], asked())).state.draft?.house?.houseId).toBe('h2');
    await talk(p, ['спасибо', 'меню'], asked());
    expect((await talk(p, ['течёт кран'], asked(1, past()))).state.draft).not.toBeNull();
    expect(p.added).toHaveLength(0);
  });

  it('заявку закрыли раньше ответа — текст разбирается обычно, а не теряется', async () => {
    const o = await talk(withRequests(req(1, 'closed')), ['течёт кран'], asked());
    expect(o.state.ask).toBeUndefined();
    expect(o.state.draft?.problem).toBe('течёт кран');
  });
});

describe('об опасности написали к завершённой заявке', () => {
  it('новая заявка сразу, без вопросов; черновик о другом не теряется; следующие слова — в новую', async () => {
    const p = withRequests(req(9, 'closed'));
    const draft = (await talk(p, ['течёт кран'])).state;
    const o = await talk(p, ['сильно пахнет газом'], { ...draft, step: 'note', talk: { number: 9, back: draft.step, until: soon() } });
    expect(p.submitted).toHaveLength(1);
    expect(p.submitted[0]!.draft).toMatchObject({ problem: 'сильно пахнет газом', kind: 'gas', house: { houseId: 'h1' }, flat: '7' });
    expect(textOf(o)).toContain('Заявка №9 уже завершена');
    expect(textOf(o)).toContain('№1');
    expect(o.state.draft?.problem).toBe('течёт кран');
    expect(o.state.ask?.number).toBe(1);
  });

  it('слова об опасности к оценке — и к оценке, и новой заявкой; обычные слова к закрытой заявке заявкой не становятся', async () => {
    const p = withRequests(req(5, 'closed'));
    await talk(p, ['[rate:5:1]', 'пахнет газом']);
    expect(p.rated[0]!.comment).toBe('пахнет газом');
    expect(p.submitted).toHaveLength(1);
    await talk(p, ['спасибо большое'], { ...emptyState(), step: 'note', talk: { number: 5, back: 'idle', until: soon() } });
    expect(p.submitted).toHaveLength(1);
  });

  it('дом в прежней заявке не определён — обычный приём, слова об опасности уже в черновике', async () => {
    const p = withRequests({ ...req(5, 'closed'), addressText: 'где-то' });
    const o = await talk(p, ['пахнет газом'], { ...emptyState(), step: 'note', talk: { number: 5, back: 'idle', until: soon() } });
    expect(o.state).toMatchObject({ step: 'address', draft: { problem: 'пахнет газом', kind: 'gas', hazard: 'yes' } });
  });
});

describe('слова о прежней опасности без ответа на вопрос', () => {
  it('[4-B3] «Дополнить» нажали у уже закрытой: опасность — сразу новая, по названному дому; остальное — обычный разбор', async () => {
    const p = withRequests(req(9, 'closed'));
    expect(textOf(await talk(p, ['[add:9]', 'сильно пахнет газом']))).toContain('сразу оформил новую');
    await talk(p, ['[add:9]', 'пахнет газом, Примерный 11 кв 3']);
    expect(p.submitted.map((s) => [s.draft.house?.houseId, s.draft.flat])).toEqual([['h1', '7'], ['h2', '3']]);
    expect((await talk(p, ['[add:9]', 'течёт кран'])).state).toMatchObject({ step: 'hazard', draft: { problem: 'течёт кран' } });
    expect(textOf(await talk(p, ['[add:9]', 'меню']))).not.toContain('завершена');
    expect(p.submitted).toHaveLength(2);
  });

  const gas = (status: string) => withRequests({ ...req(3, status), title: 'Запах газа' }, req(4));

  it.each(['опять пахнет', 'запах ещё чувствуется', 'снова пахнет газом', 'Выдуманная 15, всё ещё пахнет'])('[4-B4] «%s» без кнопок — к заявке о газе: открытая дополняется, вместо закрытой новая', async (text) => {
    const [open, closed] = [gas('assigned'), gas('closed')];
    expect(textOf(await talk(open, [text]))).toContain('Добавил к заявке №3');
    expect(open.added).toMatchObject([{ number: 3, text }]);
    expect(textOf(await talk(closed, [text]))).toContain('сразу оформил новую');
    expect(closed.submitted[0]!.draft).toMatchObject({ problem: expect.stringContaining(text), house: { houseId: 'h1' } });
  });

  it('[4-B4] посреди другой заявки: в том же доме — к заявке о газе, черновик цел; дом другой — в черновик', async () => {
    const p = gas('assigned');
    expect((await talk(p, ['течёт кран', 'опять пахнет'])).state).toMatchObject({ step: 'hazard', draft: { problem: 'течёт кран' } });
    await talk(p, ['течёт кран, Примерный 11', 'запах ещё чувствуется']);
    await talk(p, ['Примерный 11, опять пахнет']);
    expect(p.added).toMatchObject([{ number: 3, text: 'опять пахнет' }]);
  });

  it('понятное само по себе и без такой заявки рядом — обычный приём, а не «не понял»', async () => {
    const p = gas('assigned');
    for (const [text, step] of [['пахнет газом', 'address'], ['опять воняет из мусоропровода', 'hazard'], ['у нас пожар', 'address']] as const) expect((await talk(p, [text])).state).toMatchObject({ step, draft: { problem: text } });
    expect((await talk(withRequests(req(4)), ['опять пахнет'])).state).toMatchObject({ step: 'hazard', draft: { problem: 'опять пахнет' } });
    expect(p.added).toEqual([]);
  });
});

describe('фото', () => {
  it('без заявок — начинает новую и попадает в неё', async () => {
    const o = await talk(fakePorts(), [photo('p1'), 'течёт батарея Выдуманная 15 кв 7', '[nophone]', '[hz:no]']);
    expect(o.state.draft?.photos).toEqual(['p1']);
    expect(textOf(o)).toContain('Фото: 1');
  });

  it('есть заявка в работе — спрашивает, к какой; кнопка прикладывает один раз', async () => {
    const p = withRequests(req(1));
    const o = await talk(p, [photo('p1')]);
    expect(actions(o)).toEqual(['add:1', 'new', 'menu']);
    await talk(p, ['[add:1]'], o.state);
    expect(p.added).toEqual([{ number: 1, kind: 'message', text: '', photos: ['p1'] }]);
    expect((await talk(p, ['[new]'], o.state)).state.draft?.photos).toEqual(['p1']);
    expect((await talk(p, ['[menu]'], o.state)).state.held).toBeUndefined();
  });

  it('подпись с неисправностью — новая заявка с фото; ответ сотруднику с фото — в заявку', async () => {
    const p = withRequests(req(1));
    expect((await talk(p, [photo('p1', 'искрит розетка')])).state.draft).toMatchObject({ kind: 'electrical_fault', photos: [], number: 1 });
    // Искрит — опасность: заявка создана сразу, фото уже в ней.
    expect(p.submitted).toMatchObject([{ draft: { photos: ['p1'] } }]);
    await talk(p, [photo('p2')], asked());
    expect(p.added).toEqual([{ number: 1, kind: 'message', text: '', photos: ['p2'] }]);
  });

  it('фото не загрузилось — говорим прямо', async () => {
    expect(textOf(await talk(fakePorts(), [{ kind: 'attachment', image: true }]))).toContain('не загрузилось');
  });
});

describe('позвать человека', () => {
  it('телефоны и просьба связаться по заявке; вторая просьба не плодится', async () => {
    const p = withRequests(req(1), req(2, 'closed'));
    const o = await talk(p, ['соедините с оператором']);
    expect(textOf(o)).toContain('Ответ темы emergency_phones');
    expect(actions(o)).toEqual(['call:1', 'new', 'menu']);
    expect(textOf(await talk(p, ['[call:1]']))).toContain('Передал диспетчеру');
    expect(textOf(await talk(p, ['[call:1]']))).toContain('уже видит');
    expect(p.added).toHaveLength(1);
  });
});

describe('оценка', () => {
  it('приходит с сообщением о выполнении; высокая — спасибо, повторная не принимается', async () => {
    expect(statusNotice(5, 'Течь', 'closed')!.buttons[0]!.map((b) => b.action)).toEqual([1, 2, 3, 4, 5].map((n) => `rate:5:${n}`));
    expect(statusNotice(5, 'Течь', 'cancelled')!.buttons).toHaveLength(1);
    const p = withRequests(req(5, 'closed'));
    expect(textOf(await talk(p, ['[rate:5:5]']))).toContain('Спасибо');
    expect(textOf(await talk(p, ['[rate:5:1]']))).toContain('уже оценили');
    expect(p.rated).toEqual([{ number: 5, score: 5 }]);
  });

  it('низкая — спрашивает почему; слова пишутся к оценке, а не в новую заявку', async () => {
    const p = withRequests(req(5, 'closed'));
    const o = await talk(p, ['[rate:5:2]', 'опять течёт кран']);
    expect(p.rated).toEqual([{ number: 5, score: 2, comment: 'опять течёт кран' }]);
    expect(o.state).toMatchObject({ step: 'idle', draft: null });
    expect(actions(o)).toContain('new');
  });

  it('невыполненную и чужую оценить нельзя', async () => {
    const p = withRequests(req(5));
    expect(textOf(await talk(p, ['[rate:5:5]']))).toContain('после того, как она выполнена');
    expect(textOf(await talk(p, ['[rate:6:5]']))).toContain('Не нашёл');
  });
});

describe('моё ЖЭУ', () => {
  it('по адресу из слов, по прошлому адресу и вопросом', async () => {
    expect(textOf(await talk(fakePorts(), ['какое ЖЭУ обслуживает Выдуманная 15']))).toMatch(/ЖЭУ 1\nТелефон: 0-00-01/);
    const known: Resident = { phone: null, lastAddress: { houseId: 'h1', text: 'ул. Выдуманная, 15' } };
    expect(textOf(await talk(fakePorts(), ['[jeu]'], emptyState(), known))).toContain('ЖЭУ 1');
    const o = await talk(fakePorts(), ['телефон ЖЭУ', 'Выдуманная 15']);
    expect(textOf(o)).toContain('0-00-01');
    expect(o.state).toMatchObject({ step: 'idle', draft: null });
  });

  it('телефона или участка нет — честно и телефоны диспетчерской; жалоба на ЖЭУ — не вопрос', async () => {
    expect(textOf(await talk(fakePorts(), ['[jeu:other]', 'Примерный 11']))).toMatch(/Телефон у меня не записан[\s\S]*emergency_phones/);
    expect(textOf(await talk(fakePorts(), ['[jeu:other]', 'Учебная 3']))).toContain('не записано');
    expect(textOf(await talk(fakePorts(), ['[jeu:other]', 'Неизвестная 99']))).toContain('Не нашёл такой дом');
    expect((await talk(fakePorts(), ['[jeu:other]', 'течёт батарея'])).state.draft?.problem).toBe('течёт батарея');
  });
});

describe('часы приёма', () => {
  const closed = (p: Fake) => {
    p.hours = { open: false, next: { date: '2026-12-23', weekday: 2, inDays: 1, from: '08:00' } };
    return p;
  };
  const steps = ['течёт кран', 'Выдуманная 15 кв 2', '[nophone]', '[hz:no]'];

  it('закрыто — предупреждает сразу и один раз, не отправляет, черновик остаётся; открылось — уходит', async () => {
    const p = closed(fakePorts());
    expect(textOf(await talk(p, ['течёт кран']))).toContain('Откроется завтра в 8:00');
    expect(textOf(await talk(p, steps))).not.toContain('приём заявок закрыт');
    const o = await talk(p, [...steps, '[send]']);
    expect(p.submitted).toHaveLength(0);
    expect(o.state).toMatchObject({ step: 'confirm', draft: { problem: 'течёт кран' } });
    p.hours = { open: true, next: null };
    expect(textOf(await talk(p, ['[send]'], o.state))).toContain('принята');
  });

  it('опасность принимается в любое время', async () => {
    const p = closed(fakePorts());
    await talk(p, ['искрит розетка', 'Выдуманная 15 кв 2', '[nophone]', '[hz:yes]', '[send]']);
    expect(p.submitted).toHaveLength(1);
  });
});
