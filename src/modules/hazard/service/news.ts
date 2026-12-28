// Простой повтор или что-то новое. Повтор — это когда ядро понимает каждое слово: оно уже звучало в заявке, называет ту же опасность
// и место или просто торопит. Осталось хоть одно непонятое слово — считаем, что стало хуже, и зовём всех: незнакомые слова о беде
// («еле дышим») перечислить нельзя, а слова обычного повтора — можно.
import type { HazardKind } from './hazard.ts';
import { conceptsOf, type Concept } from './lexicon.ts';
import { CLAUSES, NOT_WORSE, SHORT_FORMS, SIGNS, WORSE_ALONE } from './mention-words.ts';
import { worsens } from './mentions.ts';
import { isSameWord, normalize } from './normalize.ts';

const stems = (text: string) => new RegExp(`^(?:${text.trim().split(/\s+/u).join('|')})`, 'u');
const whole = (text: string) => new Set(text.trim().split(/\s+/u));

/** Служебные слова и слова, которыми повторяют, торопят и просят. Усиления («очень», «весь», «теперь») и люди сюда не входят. */
const PLAIN = whole(`
  а и в во на но с со к ко у о об от до за из по под над при про для или же ли бы то что чтобы как так это этот эта эти этого там тут здесь где куда откуда
  я мы вы он она они нас нам вас вам мне меня его ее их наш наша наше наши нашем нашей ваш ваши
  да уже еще опять снова вновь повторно заново все также по-прежнему прежнему сих пор тоже
  сегодня вчера сейчас утром вечером днем ночью утра вечера ночи дня час часа часов минут минуты минуту полчаса давно недавно день дни когда
  есть был была было были будет идет стоит имеется слышен слышно тянет немного слабо слабый чуть слегка легкий
  возле около рядом между внутри через прямо
  г ул д кв эт под корп стр тел no номер дом дома доме дому домом
  добрый доброе доброго привет ок хорошо понятно ясно алло
  ну ли скоро долго раньше такой такая такое такие тот те та то какой который которая первый второй третий четвертый раз место месте кран крана
  надо нужно можно прошу просим просьба скажите
  газ газа газом газу`);
const PLAIN_STEMS = stems(`
  здравствуй спасибо пожалуйст извин чувству ощуща присутств
  пишу пишем звон позвон повтор обраща обрати сообщ говор сказа жалу заявк напомин дополн уточн
  оставлял подтвержд мастер
  приезж приед приход придет придут провер посмотр пришл отправ вызов вызва разбер устрани почин исправ прим приня меры
  диспетчер бригад газов аварийн служб соседи жители жильцы жильцов адрес квартир подъезд этаж
  подвал чердак кухн лестнич площадк коридор тамбур двор улиц комнат ванн туалет`);
/** «Не прошёл», «без изменений»: всё по-прежнему. */
const UNCHANGED = stems('прош проход прекра измен меня исчез уход пропад пропал выветр');
/** Работа идёт. С отрицанием («не приехали», «не перекрыли») это уже новость. */
const PROGRESS = stems('приехал приехали выехал выезжа прибыл осмотр проверя перекры отключ закрыл жду ждем ждут работа иду едем еду начал взял принят ключ доступ проветр');
const NOT = whole('не ни нет нету никто никого никак без нельзя');
const PEOPLE: Concept[] = ['person', 'child', 'group'];

interface Word {
  text: string;
  /** Перед словом стоит «не» и подобное. */
  denied: boolean;
}

function wordsOf(clause: string): Word[] {
  const list = normalize(clause).split(' ').filter(Boolean);
  return list.flatMap((text, i) => (NOT.has(text) ? (i === list.length - 1 ? [{ text, denied: true }] : []) : [{ text, denied: NOT.has(list[i - 1] ?? '') }]));
}
const clausesOf = (text: string) => text.replace(SHORT_FORMS, '$1 ').split(/[.!?;\n]+/u).flatMap((s) => s.split(CLAUSES)).filter((c) => normalize(c));

const same = (a: Word, b: Word) => a.denied === b.denied && isSameWord(a.text, b.text);
const aboutPeople = (w: Word) => PEOPLE.some((c) => conceptsOf(w.text).has(c)) && !PLAIN_STEMS.test(w.text);
const number = (w: Word) => /^[\d/-]+\p{L}?$/u.test(w.text);

/** Слово обычного повтора: само по себе ничего нового не сообщает. */
const plain = (w: Word, kinds: HazardKind[]) => (w.denied ? UNCHANGED.test(w.text)
  : number(w) || PLAIN.has(w.text) || PLAIN_STEMS.test(w.text) || PROGRESS.test(w.text) || kinds.some((k) => SIGNS[k]?.test(w.text)));

/**
 * Есть ли в словах то, чего ядро не может объяснить как простой повтор. earlier — что об этой заявке уже говорили, kinds — какие опасности
 * она называет. О людях прежние слова не в счёт, пока не повторили всю мысль: «жильцы жалуются» и «жильцы в подвале» — разное.
 */
export function saysNews(text: string, earlier: string[], kinds: HazardKind[]): boolean {
  const had = earlier.flatMap((t) => clausesOf(t).map(wordsOf));
  const known = had.flat();
  const saidBefore = (clause: Word[]) => had.some((h) => clause.every((w) => h.some((x) => same(x, w))));
  return clausesOf(text).map(wordsOf).some((clause) => {
    if (saidBefore(clause)) return false;
    return clause.some((w) => aboutPeople(w) || (!plain(w, kinds) && !known.some((x) => same(x, w))));
  });
}

/** Тяжело дышать, лежит, ранен: беда с человеком видна и без названия опасности. */
const BODY = /(?<![\p{L}])(?:(?:не|нечем|перестал\p{L}*|еле|едва|трудно|тяжело)(?:\s+\p{L}+)?\s+(?:дыш|дых|дыхан|двига|шевел|отвеча|встает|встать)|дышать\s+(?:нечем|трудно|тяжело|невозможно))/u;
const HARM: Concept[] = ['unwell', 'hurt', 'sick', 'dizzy'];

const harmed = (words: Word[]) => words.some((w) => HARM.some((c) => conceptsOf(w.text).has(c)))
  || (words.some((w) => w.text === 'плохо') && words.some(aboutPeople));

/**
 * Опасность не названа, но по словам видно, что с ней стало хуже или пострадали люди. Сказано об открытой опасности — зовём всех.
 * earlier — что уже говорили: повторённая слово в слово мысль новостью не становится.
 */
export function worseWithoutName(text: string, earlier: string[]): boolean {
  const had = new Set(earlier.flatMap(clausesOf).map(normalize));
  return clausesOf(text).filter((c) => !had.has(normalize(c))).some((c) => {
    const n = normalize(c).replace(NOT_WORSE, ' ');
    return BODY.test(n) || WORSE_ALONE.test(n) || harmed(wordsOf(c).filter((w) => !w.denied));
  });
}

/**
 * Обращение присоединяется к аварии дома, о которой уже знают. Свои слова у каждого соседа, поэтому «новое слово» здесь ничего не значит:
 * зовут снова, когда прямо сказано, что стало хуже или пострадали люди.
 */
export const worseForHouse = (text: string | null, before: (string | null)[] = []): boolean =>
  worsens(text, before) || worseWithoutName(text ?? '', before.filter((t): t is string => t !== null));
