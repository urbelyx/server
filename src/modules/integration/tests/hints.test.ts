import { describe, expect, it } from 'vitest';
import { probeRules, runHints, HintTimeout } from '../service/hint-worker.ts';
import { validateRules } from '../service/hints.ts';

const HEAT = 'aa0e8400-e29b-41d4-a716-446655440001';
const GVS = 'aa0e8400-e29b-41d4-a716-446655440002';
const rules = [
  { pattern: 'нет (от(?![а-я])|от$)', label: 'Нет отопления', workTypeId: HEAT },
  { pattern: 'гвс', label: 'Горячая вода', workTypeId: GVS },
  { pattern: 'топят', label: 'Затопление', workTypeId: null },
  { pattern: 'ТЁПЛ', label: 'Тепло', workTypeId: null },
];
const one = async (text: string | null, wt: string | null) => (await runHints(rules, [{ text, workTypeId: wt }]))[0];

describe('расшифровка темы оператора (в отдельном потоке)', () => {
  it('первое подходящее правило своего вида работ или общее; текст: регистр, «ё», пробелы, точка', async () => {
    expect(await one('  Нет   ОТ. ', HEAT)).toBe('Нет отопления');
    expect(await one('топят сверху', null)).toBe('Затопление');
    expect(await one('Тёплый пол', null)).toBe('Тепло');
  });
  it('правило другого вида работ — неоднозначно; пустой текст и без правила — без уточнения', async () => {
    expect(await one('нет гвс', HEAT)).toBeNull();
    expect(await one('нет от', null)).toBeNull();
    expect(await one(null, HEAT)).toBeNull();
    expect(await one('в ванной', HEAT)).toBeNull();
  });
  it('вид работ сравнивается без учёта регистра UUID', async () => {
    expect(await one('нет от', HEAT.toUpperCase())).toBe('Нет отопления');
  });
  it('долгий образец останавливается по времени, основной поток не занят', async () => {
    const slow = [{ pattern: '^(а|а)*$', label: 'x', workTypeId: null }];
    const started = Date.now();
    await expect(runHints(slow, [{ text: `${'а'.repeat(40)}б`, workTypeId: null }], 300)).rejects.toBeInstanceOf(HintTimeout);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await probeRules(slow, 300)).toBe(false);
  });
});

describe('проверка образцов перед сохранением', () => {
  const save = (pattern: string) => validateRules([{ pattern, label: 'x', workTypeId: null }]);
  it('повтор без границы у группы и ссылки назад отклоняются; ? и {n,m} у группы — можно', async () => {
    for (const p of ['(а+)+$', '(?:а|б)*', '(а){2,}', '(а)\\1', '(?<x>а)\\k<x>', '(']) await expect(save(p)).rejects.toThrow();
    for (const p of ['(?:кр\\.?|кран)\\s*гвс', '(?:от)?', '(а){1,3}', '[(]+', '\\(+', 'теч[^,]{0,12}от']) await expect(save(p)).resolves.toBeUndefined();
  });
  it('медленный, но формально допустимый образец отклоняется прогоном', async () => {
    await expect(save('(а|а|аа){1,40}$')).rejects.toThrow(/медленно/);
  });
});
