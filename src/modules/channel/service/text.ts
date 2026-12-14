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

/** Похоже на вопрос: знак вопроса или вопросительное слово в начале. */
export function looksLikeQuestion(raw: string): boolean {
  if (/\?\s*$|\?\s/u.test(raw)) return true;
  return /^(?:а\s+)?(?:когда|почему|зачем|сколько|как|где|куда|кто|какой|какая|какие|какое|что|чем|можно ли|подскажите|скажите|можно)(?![\p{L}])/u.test(
    normalize(raw),
  );
}

/** Текст без вложенных пробелов и с ограничением длины — для описания задачи. */
export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}
