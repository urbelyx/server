// Набор сообщений для проверки узнавания опасности: чтение файла и отчёт. Формат — scripts/danger-check/README.md.
import { readFileSync } from 'node:fs';

export interface Said {
  text: string;
  from: 'resident' | 'staff';
  pauseHours: number;
}
export interface Scenario {
  id: string;
  category: string;
  expect: 'danger' | 'ordinary' | 'unclear';
  kinds: string[];
  messages: Said[];
}
export interface Result {
  scenario: Scenario;
  way: string;
  kinds: string[];
  /** На каком сообщении поднялась тревога, с первого. */
  at: number | null;
  /** Что стало с сообщением без тревоги. */
  fate: string;
}

const said = (m: string | Partial<Said>): Said =>
  typeof m === 'string' ? { text: m, from: 'resident', pauseHours: 0 } : { text: String(m.text), from: m.from ?? 'resident', pauseHours: m.pauseHours ?? 0 };
const EXPECT = ['danger', 'ordinary', 'unclear'];

export function readSet(path: string): Scenario[] {
  const lines = readFileSync(path, 'utf8').replace(/^\uFEFF/u, '').split(/\r?\n/u).filter((l) => l.trim());
  const rows = path.endsWith('.jsonl') ? lines.map((l) => JSON.parse(l) as Record<string, unknown>) : fromTable(lines);
  return rows.map((r, i) => {
    if (!EXPECT.includes(String(r.expect))) throw new Error(`Сценарий ${String(r.id ?? i + 1)}: expect должен быть ${EXPECT.join(', ')}`);
    const messages = (r.messages as (string | Partial<Said>)[] | undefined) ?? String(r.text ?? '').split(' || ');
    const kinds = Array.isArray(r.kinds) ? r.kinds.map(String) : String(r.kinds ?? '').split(',').map((k) => k.trim()).filter(Boolean);
    return { id: String(r.id ?? i + 1), category: String(r.category ?? ''), expect: r.expect as Scenario['expect'], kinds, messages: messages.map(said) };
  });
}

function fromTable(lines: string[]): Record<string, unknown>[] {
  const names = lines[0]!.split('\t').map((x) => x.trim());
  return lines.slice(1).map((l) => Object.fromEntries(l.split('\t').map((v, i) => [names[i] ?? `x${i}`, v])));
}

const share = (n: number, of: number) => (of ? `${n} из ${of}` : '—');
const missed = (r: Result) => r.scenario.expect === 'danger' && r.at === null;
const wrong = (r: Result) => r.scenario.expect === 'ordinary' && r.at !== null;

function line(name: string, list: Result[]): string {
  const danger = list.filter((r) => r.scenario.expect === 'danger');
  const ordinary = list.filter((r) => r.scenario.expect === 'ordinary');
  const named = danger.filter((r) => r.scenario.kinds.length);
  const right = named.filter((r) => r.scenario.kinds.every((k) => r.kinds.includes(k)));
  return [name.padEnd(34), share(danger.filter((r) => r.at !== null).length, danger.length).padEnd(14),
    share(ordinary.filter((r) => r.at !== null).length, ordinary.length).padEnd(14), share(right.length, named.length)].join(' ');
}

export function reportOf(results: Result[], show: boolean): string {
  const ways = [...new Set(results.map((r) => r.way))];
  const text = (r: Result) => (show ? `  ${r.scenario.messages.map((m) => m.text).join(' || ')}` : '');
  return ways.map((way) => {
    const list = results.filter((r) => r.way === way);
    const categories = [...new Set(list.map((r) => r.scenario.category))];
    const fates = [...new Set(list.filter(missed).map((r) => r.fate))].map((f) => `${f}: ${list.filter((r) => missed(r) && r.fate === f).length}`);
    return [
      `\n== ${way}`, ['категория'.padEnd(34), 'опасных узнано'.padEnd(14), 'ложных тревог'.padEnd(14), 'верный вид'].join(' '),
      ...categories.map((c) => line(c, list.filter((r) => r.scenario.category === c))), line('ВСЕГО', list),
      `Пропущенные: ${fates.join('; ') || 'нет'}`,
      ...list.filter(missed).map((r) => `  пропуск ${r.scenario.id} (${r.fate})${text(r)}`),
      ...list.filter(wrong).map((r) => `  ложная ${r.scenario.id} (${r.kinds.join(', ')})${text(r)}`),
      ...list.filter((r) => r.scenario.expect === 'unclear').map((r) => `  неясный ${r.scenario.id}: ${r.kinds.join(', ') || r.fate}${text(r)}`),
      ...list.filter((r) => r.scenario.expect === 'danger' && (r.at ?? 0) > 1).map((r) => `  тревога ${r.scenario.id} на ${r.at}-м сообщении`),
    ].join('\n');
  }).join('\n');
}
