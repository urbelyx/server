// Обезличивание текста жителя перед помощником (ИИ). Два шага: (1) убрать известные виды личных данных и каждое имя
// собственное не в начале предложения; (2) проверить результат и отказаться целиком, если осталось что-то похожее на личное.
// Нарочно с запасом: потерять название места для разбора «нет света во втором подъезде» не страшно, отправить имя — нельзя.
// Перенесено из старой системы (ai-engine/privacy-filter.js) вместе с её проверками; улицы берутся из реестра домов.
import * as w from './privacy-words.ts';

export type Prepared = { ok: true; text: string } | { ok: false; reason: 'empty' | 'residual_personal_data' | 'nothing_left_to_analyze' | 'mostly_personal_data' };

const P = w.PLACEHOLDERS;

function clean(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/gu, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ')
    .replace(/[ \t]+/gu, ' ')
    .replace(/\s*\n\s*/gu, '\n')
    .trim();
}

/** Сообщение заглавными — в строчные, чтобы крик не приняли за кучу имён. */
function lowerShouting(text: string): string {
  const letters = text.match(/[A-Za-zА-Яа-яЁё]/gu) ?? [];
  if (letters.length < 8) return text;
  const upper = letters.filter((l) => l === l.toLocaleUpperCase('ru-RU') && l !== l.toLocaleLowerCase('ru-RU')).length;
  return upper / letters.length > 0.6 ? text.toLocaleLowerCase('ru-RU') : text;
}

function atSentenceStart(text: string, offset: number): boolean {
  const before = text.slice(0, offset).replace(/[\s"«»“”'([]+$/u, '');
  return before === '' || /[.!?…:;\n—–-]$/u.test(before);
}

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

class Redactor {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  /** Группы образца передаются по местам (необязательная группа — undefined). */
  sub(pattern: RegExp, kind: w.PlaceholderKind, replacement: string | ((m: string, ...g: (string | undefined)[]) => string) = P[kind]) {
    this.text = this.text.replace(pattern, (m: string, ...rest: unknown[]) =>
      typeof replacement === 'function' ? replacement(m, ...(rest.slice(0, -2) as (string | undefined)[])) : replacement);
  }
}

function contacts(r: Redactor) {
  r.sub(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, 'email');
  r.sub(/(?:https?:\/\/|www\.|t\.me\/|vk\.(?:com|ru)\/|wa\.me\/|max\.ru\/|ok\.ru\/)\S*/giu, 'link');
  r.sub(/\b[\w-]+(?:\.[\w-]+)*\.(?:ru|com|net|org|рф|su|info|biz|me|io|by|kz)(?:\/\S*)?\b/giu, 'link');
  r.sub(/(?<![\w])@[A-Za-z0-9_.]{3,}/gu, 'handle');
  // Телефон в любом виде: десять и больше цифр с разделителями или короткий местный «5-12-34».
  r.sub(/(?<![\d])(?:\+?\d[\s()\-.]*){10,}(?![\d])/gu, 'phone', (m) => `${P.phone}${(m.match(/[\s()\-.]*$/u)?.[0] ?? '').replace(/[()]/gu, '')}`);
  r.sub(/(?<![\d])\d{1,3}[-\s.]\d{2}[-\s.]\d{2}(?![\d])/gu, 'phone');
  r.sub(/\d{5,}/gu, 'number');
}

function places(r: Redactor, streets: string[]) {
  r.sub(new RegExp(`(?<![А-Яа-яЁё])(?:${w.NUMBER_WORD}[а-яё-]*\\s+){1,3}квартир[а-яё]*`, 'giu'), 'apartment');
  r.sub(/(?:кв(?:артир[а-яё]*)?\.?|комн(?:ат[а-яё]*)?\.?|оф(?:ис[а-яё]*)?\.?)\s*№?\s*\d+[а-яa-z]?/giu, 'apartment');
  r.sub(/(?<![А-Яа-яЁё])(?:д(?:ом[а-яё]*)?\.?|дом[а-яё]*)\s*№?\s*\d+[а-яa-z]?(?:\/\d+)?(?:\s*(?:корп(?:ус)?\.?|к\.|стр(?:оение)?\.?)\s*\d+)?/giu, 'house');
  r.sub(new RegExp(`(?<![А-Яа-яЁё])${w.STREET_TYPE}\\s+[A-Za-zА-Яа-яЁё0-9.\\-]+(?:\\s+[А-ЯЁ][а-яё-]+)?(?:\\s*,?\\s*\\d+[а-яa-z]?(?:/\\d+)?)?`, 'giu'), 'address');
  for (const name of streets) {
    r.sub(new RegExp(`(?<![А-Яа-яЁё])${escapeRe(name).replace(/\\\s/gu, '\\s+')}(?:[а-яё]{0,3})?(?![А-Яа-яЁё])(?:\\s*,?\\s*\\d+[а-яa-z]?(?:[-/]\\d+)?)?`, 'giu'), 'address');
  }
  r.sub(w.PLACE_NAMES, 'proper');
}

/** Номер машины, почта в обход, ник без «@», номер словами. */
function awkward(r: Redactor) {
  r.sub(/(?<![А-Яа-яЁёA-Za-z0-9])[АВЕКМНОРСТУХABEKMHOPCTYX]\s?\d{3}\s?[АВЕКМНОРСТУХABEKMHOPCTYX]{2}\s?\d{2,3}(?![А-Яа-яЁёA-Za-z0-9])/giu, 'number');
  r.sub(/[\w.+-]+\s*[[(]\s*(?:at|собака)\s*[\])]\s*[\w.-]+(?:\s*[[(]\s*(?:dot|точка)\s*[\])]\s*[\w-]+)*/giu, 'email');
  r.sub(/(?<![А-Яа-яЁёA-Za-z0-9_.-])[\w.-]+\s+собака\s+[\w.-]+(?:\s+точка\s+[\w-]+)+/giu, 'email');
  r.sub(/((?:ник(?:нейм[а-яё]*)?|логин[а-яё]*|аккаунт[а-яё]*|профил[а-яё]*|телеграм[а-яё]*|телег[а-яё]*|ватсап[а-яё]*|whatsapp|вайбер[а-яё]*|viber|инст[а-яё]*|вк|vk|в контакте)\s*[:\-—]?\s*(?:id\s*)?)[A-Za-z0-9_.]{3,}/giu,
    'handle', (_m, cue) => `${cue ?? ''}${P.handle}`);
  r.sub(/(?<![A-Za-z0-9_.])[A-Za-z][A-Za-z0-9]*(?:[_.][A-Za-z0-9]+)+(?![A-Za-z0-9_.])/gu, 'handle');
  r.sub(/(?<![A-Za-z0-9_.])[A-Za-z]{3,}\d{2,}(?![A-Za-z0-9_.])/gu, 'handle');
  r.sub(new RegExp(`(?<![А-Яа-яЁё])${w.NUMBER_TOKEN}(?:[\\s,.\\-]+${w.NUMBER_TOKEN}){4,}`, 'giu'), 'phone');
}

/** Имена без оглядки на регистр: люди пишут их и строчными. */
function names(r: Redactor) {
  const SURNAME_WORD = new RegExp(`^[а-яё]{3,}${w.SURNAME_ENDING}$`, 'iu');
  // Отчество — имя только сразу после имени из списка («иван иванович», «петрова анна сергеевна»).
  r.sub(/(?<![а-яё])(?:([а-яё]{2,})\s+)?([а-яё]{2,})\s+([а-яё]{3,}(?:ович|евич|ьич|овна|евна|ична|инична))(?![а-яё])/giu, 'name', (m, before, first) => {
    if (!first || !w.COMMON_FIRST_NAMES.has(first.toLocaleLowerCase('ru-RU'))) return m;
    return before && !SURNAME_WORD.test(before) && !/^[А-ЯЁ]/u.test(before) ? `${before} ${P.name}` : P.name;
  });
  // Инициалы («и.и.», «А. С.») с фамилией до или после, кроме обычных сокращений («т.е.», «т.д.»).
  r.sub(new RegExp(`(?:(?<![а-яё])[а-яё]{3,}${w.SURNAME_ENDING}\\s+)?(?<![а-яё])[а-яё]\\.\\s?[а-яё]\\.(?:\\s*[а-яё]{3,}${w.SURNAME_ENDING}(?![а-яё]))?`, 'giu'), 'name', (m) => {
    const initials = (m.match(/[а-яё]\.\s?[а-яё]\./iu)?.[0] ?? '').replace(/\s+/gu, '').toLocaleLowerCase('ru-RU');
    return w.ORDINARY_ABBREVIATIONS.has(initials) ? m : P.name;
  });
  r.sub(new RegExp(`(?<![а-яё])[а-яё]{3,}${w.SURNAME_ENDING}\\s+[а-яё]\\.(?![а-яё])`, 'giu'), 'name');
  const surname = (m: string, cue: string, word: string) =>
    w.NOT_A_NAME.some((stem) => word.toLocaleLowerCase('ru-RU').startsWith(stem)) ? m : `${cue}${P.name}`;
  r.sub(new RegExp(`(?<![А-Яа-яЁё])(${w.PERSON_CUE}\\s+)([а-яё]{3,}(?:ов|ев|ёв|ин|ын)(?:а|у|ы|ым|ой|ых|ами)?|[а-яё]{3,}(?:ск(?:ий|ая|ой|ого|их)|цк(?:ий|ая|их)|енко|юк|ук))(?![а-яё])`, 'giu'), 'name',
    (m, cue, word) => surname(m, cue!, word!));
  // После «от» и «у» — только родительный падеж фамилии («у петрова»), а не «от проводов».
  r.sub(/(?<![А-Яа-яЁё])((?:от|у)\s+)([а-яё]{3,}(?:(?:ов|ев|ёв|ин|ын)(?:а|ой|ых)|(?:ск|цк)(?:ого|ой|их)))(?![а-яё])/giu, 'name', (m, cue, word) => surname(m, cue!, word!));
  r.sub(new RegExp(`(?:[А-ЯЁ][а-яё]+\\s+){0,2}[А-ЯЁ][а-яё]*${w.PATRONYMIC}(?![А-Яа-яЁё])(?:\\s+[А-ЯЁ][а-яё]+)?`, 'gu'), 'name');
  r.sub(/(?<![А-Яа-яЁёA-Za-z])((?:меня зовут|мо[её] имя|я\s*[-—:]|это\s+я|с уважением|подпись)\s*[,:]?\s*)([А-ЯЁA-Za-zа-яё][а-яёa-z]+(?:\s+[А-ЯЁA-Z][а-яёa-z]+){0,2})/giu, 'name',
    (m, prefix, name) => (/^(?:я|это)/iu.test(prefix!) && name![0] === name![0]!.toLocaleLowerCase('ru-RU') ? m : `${prefix}${P.name}`));
}

/** Каждое слово с заглавной не в начале предложения — имя, улица или город. */
function properNouns(r: Redactor) {
  r.text = r.text.replace(/(?<![А-Яа-яЁёA-Za-z-])[А-ЯЁ][а-яё]{2,}(?:-[А-ЯЁа-яё][а-яё]*)?|(?<![А-Яа-яЁёA-Za-z-])[A-Z][a-z]{2,}/gu, (word, offset: number, whole: string) => {
    if (w.COMMON_FIRST_NAMES.has(word.toLocaleLowerCase('ru-RU'))) return P.name;
    return atSentenceStart(whole, offset) ? word : P.proper;
  });
  r.text = r.text.replace(/(?<![А-Яа-яЁёA-Z-])[А-ЯЁA-Z]{2,}(?![А-Яа-яЁёA-Z])/gu, (word) => (w.ALLOWED_ABBREVIATIONS.has(word) ? word : P.proper));
  // Число сразу после убранного названия — номер дома.
  r.text = r.text.replace(/(\[(?:название|адрес|дом)\])\s*,?\s*\d+[а-яa-z]?(?:[-/]\d+)?/giu, '$1');
}

/**
 * Текст, который можно отдать помощнику, или отказ. streets — названия улиц из реестра домов, найденные в тексте:
 * они убираются и без слова «ул.».
 */
export function prepareForAssistant(input: string | null | undefined, streets: string[] = [], limit = 1200): Prepared {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, reason: 'empty' };
  const original = clean(input);
  if (!original) return { ok: false, reason: 'empty' };
  const r = new Redactor(lowerShouting(original.slice(0, limit * 2)));
  contacts(r);
  places(r, [...new Set(streets.filter((s) => s.length >= 4))].slice(0, 50));
  awkward(r);
  names(r);
  properNouns(r);
  const text = r.text.replace(/(\[[а-яё/ ]+\])(?:[\s,.;:]*\1)+/giu, '$1').replace(/\s{2,}/gu, ' ').trim().slice(0, limit);

  // Проверка: ничего похожего на личное не должно остаться. Иначе — отказ, а не «почти чистый» текст.
  const stripped = text.replace(/\[[а-яё/ ]+\]/giu, ' ');
  const residualPatronymic = new RegExp(`(?<![А-Яа-яЁё])[А-ЯЁ][а-яё]*${w.PATRONYMIC}(?![А-Яа-яЁё])`, 'u');
  if (/\d{4,}|@|https?:|www\.|\+7|\b8\s*\(?9\d\d|[A-Za-z]+\d{2,}|[A-Za-z0-9]+_[A-Za-z0-9]+/u.test(stripped) || residualPatronymic.test(stripped)) {
    return { ok: false, reason: 'residual_personal_data' };
  }
  const kept = (stripped.match(/[A-Za-zА-Яа-яЁё]/gu) ?? []).length;
  const all = (original.slice(0, limit * 2).match(/[A-Za-zА-Яа-яЁё]/gu) ?? []).length;
  if (kept < 6) return { ok: false, reason: 'nothing_left_to_analyze' };
  if (all > 0 && kept / all < 0.2) return { ok: false, reason: 'mostly_personal_data' };
  return { ok: true, text };
}
