// «Мой лицевой счёт» в боте на выдуманных данных: галочка, номер только кнопкой, номер счёта и сумма, отвязка.
import { describe, expect, it } from 'vitest';
import { parseAccountNumber, parseAmount } from '../service/account-check.ts';
import { handle } from '../service/engine.ts';
import { emptyState, type DialogState, type Input, type Outcome, type Resident } from '../service/types.ts';
import { fakePorts, type Fake } from './fake-ports.ts';

const on: Resident = { phone: '+79000000001', lastAddress: null, phoneVerified: true, accounts: true };

async function talk(ports: Fake, steps: (string | Input)[], resident: Resident = on): Promise<Outcome & { all: string[] }> {
  let state: DialogState = emptyState();
  let last: Outcome = { state, replies: [] };
  const all: string[] = [];
  for (const s of steps) {
    const input: Input = typeof s !== 'string' ? s : s.startsWith('[') ? { kind: 'button', action: s.slice(1, -1) } : { kind: 'text', text: s };
    last = await handle(ports, state, resident, input);
    state = last.state;
    all.push(...last.replies.map((r) => r.text));
  }
  return { ...last, all };
}
const actions = (o: Outcome) => o.replies.flatMap((r) => r.buttons.flat().map((b) => b.action ?? b.kind));

describe('счёт жителя: галочка', () => {
  it('выключена — кнопки нет в меню, нажатие и слова «мой долг» ничего не показывают', async () => {
    const off: Resident = { ...on, accounts: false };
    expect(actions(await talk(fakePorts(), ['[menu]'], off))).not.toContain('acc');
    const o = await talk(fakePorts(), ['[acc]'], off);
    expect(o.all.join(' ')).not.toMatch(/лицев|квитанц/i);
    expect((await talk(fakePorts(), ['мой долг'], off)).state.step).not.toMatch(/^acc/);
  });

  it('включена — кнопка в меню', async () => {
    expect(actions(await talk(fakePorts(), ['[menu]']))).toContain('acc');
  });
});

describe('счёт жителя: проверка', () => {
  it('номер, сумма из квитанции — сводка без ФИО и телефона', async () => {
    const o = await talk(fakePorts(), ['[acc]', '[acc:start]', '900-001', '700,50']);
    expect(o.state.step).toBe('idle');
    const text = o.replies[0]!.text;
    expect(text).toContain('Готово, счёт привязан.');
    expect(text).toContain('к оплате 700,50 ₽');
    expect(text).toContain('поверка до 01.01.2027');
    expect(text).not.toContain('+7900');
    expect(actions(o)).toContain('acc:unlink');
  });

  it('просит сумму за названный месяц', async () => {
    const o = await talk(fakePorts(), ['[acc:start]', '900001']);
    expect(o.state).toMatchObject({ step: 'acc_amount', acc: { number: '900001', field: 'toPay' } });
    expect(o.replies[0]!.text).toContain('ноябрь 2026');
  });

  it('номер набран руками (не кнопкой) — просим кнопку, текст номера не принимаем', async () => {
    const typed: Resident = { ...on, phoneVerified: false };
    const o = await talk(fakePorts(), ['[acc:start]', '+79000000001'], typed);
    expect(o.state.step).toBe('acc_phone');
    expect(actions(o)).toContain('contact');
    const next = await talk(fakePorts(), ['[acc:start]', { kind: 'contact', phone: '+79000000001', verified: true }], typed);
    expect(next.state.step).toBe('acc_number');
    const fake = await talk(fakePorts(), ['[acc:start]', { kind: 'contact', phone: '+79000000001', verified: false }], typed);
    expect(fake.state.step).toBe('acc_phone');
  });

  it('не совпало — сколько попыток осталось, снова номер; «меню» выходит из проверки', async () => {
    const o = await talk(fakePorts(), ['[acc:start]', '900001', '1']);
    expect(o.state.step).toBe('acc_number');
    expect(o.replies[0]!.text).toContain('Осталось попыток: 2');
    const out = await talk(fakePorts(), ['[acc:start]', 'меню']);
    expect(out.state.step).toBe('idle');
  });

  it('неверный вид номера и суммы', async () => {
    expect((await talk(fakePorts(), ['[acc:start]', 'не знаю'])).state.step).toBe('acc_number');
    expect((await talk(fakePorts(), ['[acc:start]', '900001', 'много'])).state.step).toBe('acc_amount');
  });

  it('отвязка', async () => {
    const o = await talk(fakePorts(), ['[acc:start]', '900001', '700.5', '[acc:unlink]', '[acc]']);
    expect(o.replies[0]!.text).toContain('Чтобы показать долг и квитанцию');
  });

  it('черновик заявки не теряется при заходе в счёт', async () => {
    const o = await talk(fakePorts(), ['течёт батарея', '[acc]', '[menu]']);
    expect(o.state.draft?.problem).toBe('течёт батарея');
    expect(actions(o)).toContain('resume');
  });
});

describe('разбор номера и суммы', () => {
  it('суммы', () => {
    expect(parseAmount('1 520,40 руб.')).toBe(1520.4);
    expect(parseAmount('700')).toBe(700);
    expect(parseAmount('-35,10')).toBe(-35.1);
    expect(parseAmount('семьсот')).toBeNull();
    expect(parseAmount('1.234.5')).toBeNull();
  });
  it('номера счетов', () => {
    expect(parseAccountNumber('12 345-678')).toBe('12345678');
    expect(parseAccountNumber('12a')).toBeNull();
    expect(parseAccountNumber('123')).toBeNull();
  });
});
