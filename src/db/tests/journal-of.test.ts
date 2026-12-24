import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sources = globSync('src/**/*.ts').filter((f) => !f.includes('tests') && !f.endsWith('journal-of.ts')).map((f) => ({ f, text: readFileSync(f, 'utf8') }));

/** Из-за правила строк перевод «номер в текст» и обратно не пускает условие в указатель (src/db/journal-of.ts). */
describe('номера в запросах сравниваются так, чтобы работал указатель', () => {
  it('номер записи не сравнивают с object_id через «::text»: только journalOf, иначе база читает весь журнал', () => {
    expect(sources.length).toBeGreaterThan(300);
    expect(sources.filter((s) => /object_id\s*(?:=|<>|in\b)\s*\(?[\w.${}]+::text/.test(s.text)).map((s) => s.f)).toEqual([]);
  });
  it('номер, полученный из текста столбца, берут в подзапросе с offset 0', () => {
    const casts = sources.flatMap((s) => [...s.text.matchAll(/\b[a-z]\.\w+::uuid|->>'\w+'\)?::uuid/g)].map((m) => ({ f: s.f, after: s.text.slice(m.index, m.index + 60) })));
    expect(casts.length).toBeGreaterThan(0);
    expect(casts.filter((c) => !c.after.includes('offset 0')).map((c) => c.f)).toEqual([]);
  });
});
