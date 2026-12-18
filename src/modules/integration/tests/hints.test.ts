import { describe, expect, it } from 'vitest';
import { compile, hintFor, normalizeHintText } from '../service/hints.ts';

const rules = compile([
  { pattern: 'нет (от(?![а-я])|от$)', label: 'Нет отопления', workTypeId: 'heat' },
  { pattern: 'гвс', label: 'Горячая вода', workTypeId: 'gvs' },
  { pattern: 'топят', label: 'Затопление сверху', workTypeId: null },
]);

describe('расшифровка темы оператора', () => {
  it('текст приводится: регистр, «ё», пробелы, точка в конце', () => {
    expect(normalizeHintText('  Нет   ОТ. ')).toBe('нет от');
    expect(normalizeHintText('Течёт')).toBe('течет');
  });
  it('первое подходящее правило своего вида работ или общее', () => {
    expect(hintFor(rules, 'Нет от.', 'heat')).toBe('Нет отопления');
    expect(hintFor(rules, 'топят сверху', 'heat')).toBe('Затопление сверху');
    expect(hintFor(rules, 'топят сверху', null)).toBe('Затопление сверху');
  });
  it('правило другого вида работ — неоднозначно, без уточнения; пустой текст — без уточнения', () => {
    expect(hintFor(rules, 'нет гвс', 'heat')).toBeNull();
    expect(hintFor(rules, 'нет от', null)).toBeNull();
    expect(hintFor(rules, null, 'heat')).toBeNull();
    expect(hintFor(rules, 'в ванной', 'heat')).toBeNull();
  });
});
