// Приведение текста жителя к одному виду для правил: нижний регистр, «ё» → «е», без знаков.
// Русский латиницей («net vody») читается как кириллица, если в сообщении нет ни одной русской буквы.

const DIGRAPHS: [string, string][] = [
  ['shch', 'щ'], ['sch', 'щ'], ['zh', 'ж'], ['ch', 'ч'], ['sh', 'ш'], ['kh', 'х'], ['ts', 'ц'],
  ['yu', 'ю'], ['ya', 'я'], ['yo', 'е'], ['ye', 'е'], ['iy', 'ий'], ['yy', 'ый'],
];
const LETTERS: Record<string, string> = {
  a: 'а', b: 'б', v: 'в', w: 'в', g: 'г', d: 'д', e: 'е', z: 'з', i: 'и', j: 'й', k: 'к', q: 'к', l: 'л', m: 'м',
  n: 'н', o: 'о', p: 'п', r: 'р', s: 'с', t: 'т', u: 'у', f: 'ф', h: 'х', c: 'ц', x: 'кс', "'": 'ъ',
};
/** Латинские буквы, похожие на русские, внутри русского слова («вoда» с латинской o). */
const LOOKALIKE: Record<string, string> = { a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', x: 'х', y: 'у', k: 'к', m: 'м', t: 'т', h: 'н' };

function fromLatin(text: string): string {
  if (/[Ѐ-ӿ]/u.test(text) || !/[a-z]{2}/iu.test(text)) return text;
  return text.toLowerCase().replace(/[a-z']+/gu, (word) => {
    let out = word.replace(/^pod'?(?=ezd)/u, 'подъ');
    for (const [latin, cyr] of DIGRAPHS) out = out.replaceAll(latin, cyr);
    out = out.replace(/(?<=[aeiouаеиоуыэюя])y/gu, 'й').replaceAll('y', 'ы');
    return out.replace(/[a-z']/gu, (ch) => LETTERS[ch] ?? ch);
  });
}

/** Текст для правил: только буквы и цифры через один пробел. Дефис и дробь между цифрами сохраняются («11-5», «8/1»). */
export function normalize(value: string | null | undefined): string {
  let text = fromLatin(String(value ?? '').normalize('NFKC')).toLocaleLowerCase('ru-RU').replaceAll('ё', 'е');
  text = text.replace(/[\p{L}\p{N}]+/gu, (t) => (/[а-я]/u.test(t) ? t.replace(/[aeopcxykmth]/gu, (ch) => LOOKALIKE[ch] ?? ch) : t));
  return text
    .replace(/(\d)\s*([-/])\s*(\d)/gu, '$1$2$3')
    .replace(/[^\p{L}\p{N}/-]+|(?<!\d)[-/]|[-/](?!\d)/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Расстояние между словами с учётом перестановки соседних букв. */
export function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

/** Одно слово с опечаткой или другим окончанием. Числа и короткие слова сравниваются точно. */
export function isSameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const len = Math.min(a.length, b.length);
  if (len < 4 || /\d/u.test(a + b)) return false;
  return Math.abs(a.length - b.length) <= 2 && distance(a, b) <= (len >= 7 ? 2 : 1);
}
