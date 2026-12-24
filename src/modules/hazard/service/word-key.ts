import { isOrdinary } from './ordinary.ts';

// Слово «как слышится»: «утичка», «кепяток», «абвалилась», «лефте» и «взрыф» совпадают с правильным написанием.
const SOUND: Record<string, string> = {
  о: 'а', е: 'и', я: 'и', э: 'и', ы: 'и', ъ: '', ь: '', й: '', б: 'п', в: 'ф', г: 'к', д: 'т', ж: 'ш', з: 'с', щ: 'ш',
};

export function wordKey(word: string): string {
  return word.replace(/ть?ся$|тца$|цца$/u, 'ца').replace(/[сз]ч/gu, 'щ').replace(/[а-я]/gu, (ch) => SOUND[ch] ?? ch).replace(/(.)\1+/gu, '$1');
}

/** Короче этого слова с разным смыслом звучат одинаково («газ» и «касса»). */
const SOUNDS_FROM = 5;
const TYPO_FROM = 6;

/** Основа без одной буквы или с двумя переставленными: так ошибаются при быстром наборе. Лишнюю букву в слове ищем так же. */
function slips(key: string): string[] {
  const at = [...key].map((_, i) => i).slice(1);
  return [
    ...at.slice(0, -1).map((i) => key.slice(0, i) + key.slice(i + 1)),
    ...at.slice(0, -1).map((i) => key.slice(0, i) + key[i + 1]! + key[i]! + key.slice(i + 2)),
  ].filter((x) => !/(.)\1/u.test(x));
}

/** Поиск по началу слова: одинаково быстрый при любом числе основ. */
class Prefixes<T> {
  private readonly found = new Map<string, T[]>();
  add = (start: string, value: T) => void this.found.set(start, [...(this.found.get(start) ?? []), value]);
  of = (word: string): T[] => Array.from({ length: word.length }, (_, i) => this.found.get(word.slice(0, i + 1)) ?? []).flat();
}

/** Указатель основ. Основа совпадает с началом слова, «=слово» — слово целиком. */
export class Stems<T> {
  private readonly whole = new Map<string, T[]>();
  private readonly exact = new Prefixes<T>();
  private readonly sound = new Prefixes<T>();
  private readonly slipped = new Prefixes<T>();
  /** Основы, в слове с которыми ищем лишнюю букву. */
  private readonly long = new Prefixes<T>();

  add(source: string, value: T): void {
    if (source.startsWith('=')) return void this.whole.set(source.slice(1), [...(this.whole.get(source.slice(1)) ?? []), value]);
    this.exact.add(source, value);
    const key = wordKey(source);
    if (source.length < SOUNDS_FROM) return;
    if (key.length >= 4) this.sound.add(key, value);
    if (key.length < TYPO_FROM) return;
    for (const x of slips(key)) this.slipped.add(x, value);
    this.long.add(key, value);
  }

  /** Сначала — как написано, потом — как слышится, потом — с одной лишней, пропущенной или перепутанной буквой. */
  of(word: string): T[] {
    const exact = [...(this.whole.get(word) ?? []), ...this.exact.of(word)];
    if (exact.length || word.length < SOUNDS_FROM - 1 || isOrdinary(word)) return exact;
    const key = wordKey(word);
    const sound = this.sound.of(key);
    if (sound.length || word.length < TYPO_FROM) return sound;
    const extra = [...key].flatMap((_, i) => (i ? this.long.of(key.slice(0, i) + key.slice(i + 1)) : []));
    return [...this.slipped.of(key), ...extra];
  }
}
