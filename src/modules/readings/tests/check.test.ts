import { describe, expect, it } from 'vitest';
import { checkReading, parseReading, type MeterFacts } from '../service/check.ts';
import { buildXml, fileName } from '../service/xml.ts';
import { staleProblem } from '../service/exports.ts';

const base: MeterFacts = { active: true, tariffs: 1, digits: 5, nextVerificationOn: '2027-06-01', last: { value: '100', readOn: '2026-11-20' }, consumptions: ['5', '6', '4'] };
const today = '2026-12-21';

describe('показание: разбор', () => {
  it('запятая, пробелы, ведущие нули, лишние нули после запятой', () => {
    expect(parseReading(' 00125,250 ')).toBe('125.25');
    expect(parseReading('1 234')).toBe('1234');
    expect(parseReading('0')).toBe('0');
    expect(parseReading('12.3456')).toBeNull();
    expect(parseReading('-5')).toBeNull();
    expect(parseReading('сто')).toBeNull();
  });
});

describe('показание: проверки до файла', () => {
  it('обычное — принято', () => expect(checkReading(base, '105', today)).toEqual({ status: 'accepted', problem: null }));
  it('меньше прошлого — не принято', () => expect(checkReading(base, '99.9', today).problem).toBe('less_than_previous'));
  it('больше цифр, чем разрядность — не принято', () => expect(checkReading(base, '123456', today).problem).toBe('too_long'));
  it('просрочена поверка — не принято', () => expect(checkReading({ ...base, nextVerificationOn: '2026-12-20' }, '105', today).problem).toBe('verification_overdue'));
  it('недействующий и многотарифный — не принято', () => {
    expect(checkReading({ ...base, active: false }, '105', today).problem).toBe('inactive');
    expect(checkReading({ ...base, tariffs: 2 }, '105', today).problem).toBe('multi_tariff');
  });
  it('нет прошлого — к сотруднику', () => expect(checkReading({ ...base, last: null }, '105', today)).toEqual({ status: 'review', problem: 'no_previous' }));
  it('скачок: больше 5 средних и больше 10 — к сотруднику', () => {
    expect(checkReading(base, '126', today).problem).toBe('jump');
    expect(checkReading(base, '110', today).status).toBe('accepted');
    expect(checkReading({ ...base, consumptions: ['1', '1'] }, '150', today).status).toBe('accepted');
  });
});

describe('файл показаний', () => {
  it('один cnt_values на прибор, дата дд.мм.гггг, только латиница', () => {
    const x = buildXml([{ meterExternalId: '12345', digits: 5, value: '125.25', readOn: '2026-12-21' }]);
    expect(x).toContain('<counters row_id="12345" digit="5" comment="" markers="">');
    expect(x).toContain('<cnt_values parent="12345" cr_value="125.25" cr_date="21.12.2026" type="0"/>');
    expect((x.match(/cnt_values/g) ?? []).length).toBe(1);
    expect([...x].every((ch) => ch.charCodeAt(0) < 128)).toBe(true);
    expect(fileName('2026-12-21', 2)).toBe('X_21122026_2.xml');
  });
  it('подозрительный row_id или показание — файл не собирается', () => {
    expect(() => buildXml([{ meterExternalId: '1"/><x', digits: 5, value: '1', readOn: '2026-12-21' }])).toThrow();
    expect(() => buildXml([{ meterExternalId: '1', digits: 5, value: '1e5', readOn: '2026-12-21' }])).toThrow();
  });
  it('перед файлом: прибор изменился — показание снимается', () => {
    const c = { id: 'x', meterExternalId: '1', digits: 5, value: '105', readOn: today, active: true, tariffs: 1, nextVerificationOn: null, lastValue: '100' };
    expect(staleProblem(c, today)).toBeNull();
    expect(staleProblem({ ...c, lastValue: '110' }, today)).toBe('less_than_previous');
    expect(staleProblem({ ...c, active: false }, today)).toBe('inactive');
    expect(staleProblem({ ...c, digits: null }, today)).toBe('skip');
  });
});
