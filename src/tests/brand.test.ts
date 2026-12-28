import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { brandName } from '../brand.ts';

const named = (value?: string) => brandName({ BRAND_NAME: value });

describe('название программы', () => {
  it('из настройки, пробелы по краям убираются', () => {
    expect(named('Ядро')).toBe('Ядро');
    expect(named('  Наш дом 2 ')).toBe('Наш дом 2');
  });

  it('пусто или с лишними знаками — Urbelyx', () => {
    for (const bad of [undefined, '', '  ', 'Ядро: ИРКЦ', 'Ядро\nИРКЦ', '«Ядро»', '<b>', '-Ядро', 'я'.repeat(31)]) expect(named(bad)).toBe('Urbelyx');
  });

  it('в текстах для людей названия нет: только brandName()', () => {
    const files = execSync('git ls-files src', { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.ts') && !f.includes('/tests/') && f !== 'src/brand.ts');
    const code = (f: string) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    expect(files.filter((f) => code(f).includes('Urbelyx'))).toEqual([]);
  });
});
