// Каждый названный ресурс — именно тот, которого нет. «Нет холодной воды, а у соседей вода» и «…, вода в доме» состоят из
// знакомых слов, но говорят о другом: вода где-то есть. Поэтому рядом с ресурсом, в той же части фразы, должно быть «нет».
import { plain } from './known.ts';

const words = (list: string, flags = 'u') => new RegExp(`(?<= )(?:${list})(?= )`, flags);
/** «Нет чего»: по окончанию видно, что речь об отсутствии. */
const OF = 'воды|холодной|горячей|хвс|гвс|света|отопления|водоснабжения|электричества|электроэнергии|электроснабжения|эл энергии|газа|батарей|радиаторов';
const NOUN = 'вод(?:а|ы|у|е|ой)|хвс|гвс|свет(?:а|у)?|отоплени[еяюй]|водоснабжени[еяю]|электричеств[оау]|электроэнерги[яию]|электроснабжени[еяю]|энерги[яию]|газ(?:а|у)?|батаре[яюйи]|радиатор(?:ы|а|ов)?';
const ADJECTIVE = 'холодн\\p{L}*|горяч\\p{L}*';
const ANY = words(`${NOUN}|${ADJECTIVE}`);
const IN_OF = words(OF, 'gu');
const NOUNS = words(NOUN, 'gu');
const NONE = 'нет|нету|без';
/** Слова, при которых ресурс стоит в любом падеже: «воду отключили», «свет пропал», «когда дадут воду». */
const VERB = 'отсутству[ею]т|отсутствие|отключ(?:или|ен|ена|ено|ены)|пропал[аио]?|не (?:подают|поступает|подается|идет|бежит|дают|дали|включили|включают|греют|греет)'
  + '|когда (?:же )?(?:будет|дадут|включат|подключат|появится|восстановят|подадут|вернут)'
  + '|(?:батаре[яи]|радиаторы?) (?:\\p{L}+ )?холодн\\p{L}*|холодн\\p{L}* (?:батаре[яи]|радиаторы?)';
const LACKS = words(`${NONE}|${VERB}`, 'gu');
const VERBS = words(VERB);
/** Перечисление: «нет воды, света» — во второй части только сам ресурс. */
const EXTRA = words('тоже|также|совсем|вообще|еще|и', 'gu');
const RESOURCES = words(`${NOUN}|${ADJECTIVE}|эл`, 'gu');

const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

interface Part {
  words: string;
  /** Присоединена словом «и», а не запятой или «а». */
  and: boolean;
}

/** Части фразы. Точка в сокращении («хол. воды») и «холодной и горячей воды» её не делят. */
function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  const whole = text.replace(/(?<!\p{L})(хол|гор|эл|кв|д|ул|под|эт)\./giu, '$1 ');
  for (const clause of whole.split(/[.,;:!?()\n—–]| - /u)) {
    const said = plain(clause).replace(/ так и /gu, ' так ').replace(/ (холодн\p{L}*|горяч\p{L}*) и (?=холодн|горяч)/gu, ' $1 ');
    for (const contrast of said.split(/ (?:а|но) /u)) {
      for (const [j, one] of contrast.split(/ и /u).entries()) if (one.trim()) parts.push({ words: ` ${one.trim()} `, and: j > 0 });
    }
  }
  return parts;
}

/** В этой части сказано, что ресурса нет (или спрошено, когда дадут), и лишнего ресурса рядом не названо. */
function saysNone(s: string): boolean {
  const lacks = count(s, LACKS);
  if (!lacks) return false;
  const others = s.replace(IN_OF, ' ');
  if (!ANY.test(others)) return true;
  // «Холодной воды нет вода в доме», без запятой: второе упоминание — уже не об отсутствии.
  return VERBS.test(s) && count(s, NOUNS) <= lacks;
}

export function onlyMissing(text: string | null | undefined): boolean {
  const parts = partsOf(text ?? '');
  const joins = (near: Part | undefined, and: boolean, rest: string) =>
    near !== undefined && saysNone(near.words) && (!ANY.test(rest) || (and && VERBS.test(near.words)));
  return parts.every((p, i) => {
    if (!ANY.test(p.words) || saysNone(p.words)) return true;
    if (p.words.replace(RESOURCES, ' ').replace(EXTRA, ' ').trim()) return false;
    const rest = p.words.replace(IN_OF, ' ');
    const next = parts[i + 1];
    return joins(parts[i - 1], p.and, rest) || joins(next, next?.and ?? false, rest);
  });
}
