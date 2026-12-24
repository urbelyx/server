import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('журнал в запросах', () => {
  it('номер записи не сравнивают с object_id через «::text»: только journalOf, иначе база читает весь журнал', () => {
    const files = globSync('src/**/*.ts').filter((f) => !f.includes('tests') && !f.endsWith('journal-of.ts'));
    expect(files.length).toBeGreaterThan(300);
    const bad = files.filter((f) => /object_id\s*(?:=|<>|in\b)\s*\(?[\w.${}]+::text/.test(readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });
});
