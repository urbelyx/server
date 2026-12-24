// Разговоры с ботом на выдуманных данных. Каждый случай — ошибка старого бота, найденная при проверке 11–12.12.
import { describe, expect, it } from 'vitest';
import { handle } from '../service/engine.ts';
import { emptyState, type DialogState, type Input, type Outcome, type Resident } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const nobody: Resident = { phone: null, lastAddress: null };

/** Прогнать разговор: строка — текст, `[действие]` — кнопка. */
async function talk(ports: Fake, steps: string[], resident: Resident = nobody): Promise<Outcome & { all: string[] }> {
  let state: DialogState = emptyState();
  let last: Outcome = { state, replies: [] };
  const all: string[] = [];
  for (const s of steps) {
    const input: Input = s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s };
    last = await handle(ports, state, resident, input);
    state = last.state;
    all.push(...last.replies.map((r) => r.text));
  }
  return { ...last, all };
}
const actions = (o: Outcome) => o.replies.flatMap((r) => r.buttons.flat().map((b) => b.action ?? b.kind));

describe('заявка', () => {
  it('адрес, квартира и неисправность одним сообщением — описание без адреса', async () => {
    const o = await talk(fakePorts(), ['Выдуманная 15 кв 7, течёт батарея в комнате']);
    const d = o.state.draft!;
    expect(d.house?.houseId).toBe('h1');
    expect(d.flat).toBe('7');
    expect(d.problem).toBe('течёт батарея в комнате');
    expect(d.kind).toBe('pipe_leak');
    expect(o.state.step).toBe('phone');
    expect(actions(o)).toContain('contact');
  });

  it('на шаге адреса житель пишет адрес и подробности — подробности не теряются', async () => {
    const o = await talk(fakePorts(), ['течёт батарея', 'Выдуманная 15, и ещё из крана капает']);
    expect(o.state.draft!.problem).toBe('течёт батарея. и ещё из крана капает');
    expect(o.state.draft!.house?.houseId).toBe('h1');
  });

  it('«не знаю» про опасность — идём дальше, без петли', async () => {
    const o = await talk(fakePorts(), ['течёт батарея', 'Выдуманная 15 кв 2', '[nophone]', 'не знаю']);
    expect(o.state.step).toBe('confirm');
    expect(o.state.draft!.hazard).toBe('unknown');
  });

  it('полный путь с кнопками: подача и «Мои заявки»', async () => {
    const ports = fakePorts();
    const o = await talk(ports, ['капает кран на кухне', 'Выдуманная 15 кв 2', '+7 900 000-00-00', '[hz:no]', '[send]', '[my]']);
    expect(ports.submitted).toHaveLength(1);
    expect(ports.submitted[0]!.draft).toMatchObject({ phone: '+79000000000', hazard: 'no', kind: 'pipe_leak', flat: '2' });
    expect(o.all.some((t) => t.startsWith('Заявка №1 зарегистрирована'))).toBe(true);
    expect(o.all.at(-1)).toContain('№1');
    expect(o.state.draft).toBeNull();
  });

  it('опасность есть — заявка уходит с ответом «Да», «Отправить» не нужно и второй заявки не даёт', async () => {
    const ports = fakePorts();
    const o = await talk(ports, ['течёт батарея на кухне', 'Выдуманная 15 кв 2', '+7 900 000-00-00', '[hz:yes]', '[send]', '[my]']);
    expect(ports.submitted).toHaveLength(1);
    expect(ports.submitted[0]!.draft).toMatchObject({ phone: '+79000000000', hazard: 'yes', kind: 'pipe_leak', flat: '2' });
    expect(o.all.some((t) => t.includes('Об опасности уже сообщил в диспетчерскую, заявка №1'))).toBe(true);
    expect(o.all.at(-1)).toContain('№1');
    expect(o.state.draft).toBeNull();
  });
});

describe('адрес', () => {
  it('«Примерный 11-5» — дом 11, квартира 5; «8/1» — номер дома', async () => {
    const a = await talk(fakePorts(), ['нет света, Примерный 11-5']);
    expect(a.state.draft).toMatchObject({ house: { houseId: 'h2' }, flat: '5', problem: 'нет света' });
    const b = await talk(fakePorts(), ['нет света, Примерный 8/1 кв 3']);
    expect(b.state.draft).toMatchObject({ house: { houseId: 'h3' }, flat: '3' });
  });

  it('другой город — не наш дом', async () => {
    const o = await talk(fakePorts(), ['течёт труба', 'Уфа, Выдуманная 15']);
    expect(o.state.draft!.house).toBeNull();
    expect(o.replies[0]!.text).toContain('не в нашем городе');
  });

  it('два похожих дома — житель выбирает кнопкой', async () => {
    const o = await talk(fakePorts(), ['не горит свет в подъезде', 'Учебн 3']);
    expect(o.state.step).toBe('address');
    const p = await talk(fakePorts(), ['не горит свет в подъезде, Учебная 3']);
    expect(p.state.draft!.house?.houseId).toBe('h4');
    expect(p.state.step).toBe('phone'); // подъезд — квартира не нужна
  });

  it('телефон с прошлой заявки и последний адрес подставляются', async () => {
    const known: Resident = { phone: '+79000000001', lastAddress: { houseId: 'h1', text: 'ул. Выдуманная, 15' } };
    const o = await talk(fakePorts(), ['нет горячей воды', '[addr:last]', '[common]'], known);
    expect(o.state.step).toBe('confirm');
    expect(o.state.draft!.phone).toBe('+79000000001');
  });

  it('незнакомый дом на шаге адреса — просим ещё раз', async () => {
    const o = await talk(fakePorts(), ['течёт кран', 'Несуществующая 99']);
    expect(o.state.step).toBe('address');
    expect(o.replies[0]!.text).toContain('Не нашёл такой дом');
  });
});

describe('вопросы и короткие слова', () => {
  it('«СРОЧНО ПОМОГИТЕ» — сразу телефоны и просьба описать', async () => {
    const o = await talk(fakePorts(), ['СРОЧНО ПОМОГИТЕ!!!']);
    expect(o.replies[0]!.text).toContain('Ответ темы emergency_phones');
    expect(o.state.step).toBe('problem');
  });

  it('вопрос про отопление — ответ справки, а не заявка', async () => {
    const o = await talk(fakePorts(), ['Когда дадут отопление?']);
    expect(o.replies[0]!.text).toBe('Ответ темы heating_season');
    expect(o.state.draft).toBeNull();
  });

  it('вопрос без согласованной темы — честно «нет ответа», без предложения заявки на вопрос', async () => {
    const o = await talk(fakePorts(), ['Придёт ли контролёр в этом месяце?']);
    expect(o.state.draft).toBeNull();
    expect(o.replies[0]!.text).toContain('Готового ответа');
  });

  it('домофон — справка (им занимаются другие организации)', async () => {
    const o = await talk(fakePorts(), ['не работает домофон']);
    expect(o.replies[0]!.text).toBe('Ответ темы intercom');
  });

  it('непонятное — подсказка и кнопки, не тупик', async () => {
    const o = await talk(fakePorts(), ['ыыы']);
    expect(actions(o)).toEqual(['new', 'my', 'ref']);
  });

  it('«отмена» удаляет черновик; поданную заявку житель не отменяет', async () => {
    expect((await talk(fakePorts(), ['течёт кран', 'отмена'])).state.draft).toBeNull();
    expect((await talk(fakePorts(), ['отменить'])).replies[0]!.text).toContain('только диспетчер');
  });

  it('голос или файл — просим словами', async () => {
    const o = await handle(fakePorts(), emptyState(), nobody, { kind: 'attachment', image: false });
    expect(o.replies[0]!.text).toContain('только текст и фото');
  });
});

describe('повтор вопроса кнопками (проверка на 207, 21.12)', () => {
  const known: Resident = { phone: '+79000000001', lastAddress: null };

  it('телефон известен, житель всё равно пишет номер на вопросе об опасности — «Телефон записал», вопрос один раз', async () => {
    const o = await talk(fakePorts(), ['течёт батарея', 'Выдуманная 15 кв 2', '89000000000'], known);
    expect(o.state.step).toBe('hazard');
    expect(o.replies.map((r) => r.text)).toEqual(['Телефон записал.', expect.stringContaining('Есть ли опасность')]);
    expect(o.state.draft!.phone).toBe('+79000000000');
    expect(o.all.filter((t) => t.startsWith('Есть ли опасность'))).toHaveLength(2);
  });

  it('непонятный ответ на вопрос об опасности — подсказка про кнопки', async () => {
    const o = await talk(fakePorts(), ['течёт батарея', 'Выдуманная 15 кв 2', 'ммм'], known);
    expect(o.state.step).toBe('hazard');
    expect(o.replies[0]!.text).toBe('Не понял ответ. Выберите кнопку под вопросом.');
  });

  it('подробности на карточке проверки — без «Не понял»', async () => {
    const o = await talk(fakePorts(), ['течёт батарея', 'Выдуманная 15 кв 2', '[hz:no]', 'и ещё в ванной капает кран'], known);
    expect(o.state.step).toBe('confirm');
    expect(o.replies.map((r) => r.text).join('\n')).not.toContain('Не понял');
  });
});
