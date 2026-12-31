// Опасность для жизни по одному сообщению: без базы, сети и ИИ. Ответ — только осторожный совет («Если…», «Возможно…»):
// слова жителя — не подтверждённый факт, и бот не обещает, что кто-то уже едет.
import * as w from './hazard-words.ts';
import { normalize } from './normalize.ts';
import { signsIn, withoutTwins } from './signs.ts';

/** Виды, которые умеет называть ядро. Названия и порядок — в справочнике core.danger_kinds (modules/dangers). */
export type HazardKind = 'gas' | 'carbon_monoxide' | 'trapped' | 'medical' | 'fire' | 'collapse' | 'electric_water' | 'electricity' | 'burst' | 'explosion'
  | 'falling' | 'open_shaft' | 'flood' | 'lift_trapped' | 'reported';

const CALL = 'Не ждите ответа бота.';
/** «reported» — опасность назвал сам житель, без признака в тексте; своей памятки у неё нет. */
export const HAZARD_REPLIES: Record<Exclude<HazardKind, 'reported'>, string> = {
  gas: `Если пахнет газом: не включайте и не выключайте свет и приборы, не пользуйтесь огнём, откройте окна, выйдите из помещения и позвоните 104 или 112. ${CALL}`,
  carbon_monoxide: `Возможно, это отравление угарным газом. Выведите людей на свежий воздух, не пользуйтесь лифтом, не трогайте электроприборы и позвоните 112 (газовая служба — 104). ${CALL}`,
  trapped: `Если человеку нужна помощь, немедленно позвоните 112 и назовите адрес и что происходит. ${CALL}`,
  medical: `Если человеку плохо, немедленно звоните 103 или 112. ${CALL}`,
  fire: `Если есть пожар, задымление или угроза жизни — немедленно покиньте опасное место и позвоните 112. ${CALL}`,
  explosion: `Если есть пожар, задымление или угроза жизни — немедленно покиньте опасное место и позвоните 112. ${CALL}`,
  electric_water: `Возможно, это опасно: вода рядом с электричеством. Не трогайте щиток и проводку, не стойте в воде, по возможности отойдите. При угрозе жизни звоните 112. ${CALL}`,
  // Текст из старого бота (resident-flow.js LIFT_TRAPPED_NOTICE), без правок.
  lift_trapped: 'Если кто-то застрял в лифте: нажмите в кабине кнопку вызова диспетчера и не пытайтесь открыть двери или выбраться сами. Если человеку плохо или долго никто не отвечает — звоните 112. Не ждите ответа бота.',
  burst: `Возможно, это прорыв горячей воды или пара. Не подходите близко, не трогайте трубы и проводку, предупредите соседей. При угрозе жизни звоните 112. ${CALL}`,
  electricity: `Возможно, это опасно для жизни: искрение или провод под напряжением. Не прикасайтесь, не тушите водой, отойдите и не подпускайте детей. При огне, дыме или если человека ударило током, звоните 112. ${CALL}`,
  collapse: `Если что-то обрушилось или трескается: отойдите на безопасное расстояние, не заходите под это место и не подпускайте других. Если есть пострадавшие, немедленно звоните 112. ${CALL}`,
  falling: `Возможно, это опасно: сверху что-то падает. Не подходите к этому месту, не ставьте рядом машину, предупредите соседей. Если есть пострадавшие, немедленно звоните 112. ${CALL}`,
  open_shaft: `Возможно, это опасно: открытый люк или шахта. Не подходите к краю, не подпускайте детей, предупредите соседей. Если кто-то упал, немедленно звоните 112. ${CALL}`,
  flood: `Возможно, это сильный прорыв воды. Держитесь дальше от воды, если рядом розетки, провода или щиток, и не трогайте их. При угрозе жизни звоните 112. ${CALL}`,
};

/** От самого опасного. */
export const KINDS: Exclude<HazardKind, 'reported'>[] = [
  'gas', 'carbon_monoxide', 'trapped', 'medical', 'fire', 'collapse', 'electric_water', 'electricity', 'burst', 'explosion', 'falling', 'open_shaft', 'flood', 'lift_trapped',
];

const has = (t: string, re: RegExp) => re.test(t);
const near = (t: string, a: RegExp, b: RegExp, win = 40) =>
  new RegExp(`(?:${a.source}).{0,${win}}(?:${b.source})|(?:${b.source}).{0,${win}}(?:${a.source})`, 'u').test(t);

/** Без отрицаний: «дыма нет», «газом не пахнет». */
function withoutDenied(n: string): string {
  return w.NEGATED_DANGER.reduce((t, re) => t.replace(re, ' '), n);
}

function carbonMonoxide(n: string): boolean {
  const hit = has(n, /угарн|угорел|угар(?![\p{L}])|удушь|нечем дышать|не хватает воздуха|задохн|задыха|задуш/u)
    || (has(n, /отрав/u) && has(n, /газ|угарн|дым|испарен|человек|ребен|дет[иья]|сосед|скор/u));
  if (!hit || has(n, /датчик|сигнализатор|детектор|установил|поставил/u)) return false;
  // «Душно, жара, задыхаемся» без газа и дыма — не угарный газ.
  return !(has(n, /задыха|задохн/u) && has(n, /жар[аыеуо]|душно|духот|влажн/u) && !has(n, /газ|дым|угар/u));
}

/** Человек не может выйти — только вместе с призывом о помощи или огнём и газом. Вода с «соседи не открывают» — не сюда. */
function trapped(n: string): boolean {
  if (!has(n, w.BLOCKED)) return false;
  return has(n, w.DISTRESS) || (has(n, w.PEOPLE) && has(n, /дым|пожар|горит|газ|угар/u));
}

function medical(n: string): boolean {
  if (has(n, w.MEDICAL) || has(n, w.UNWELL_PERSON)) return true;
  return has(n, w.FELL) && !has(n, w.ANIMAL_OR_THING);
}

function fire(t: string): boolean {
  const hit = has(t, /пожар(?!н|ск)|возгора|подожгл|подожжен|подпалил|пламя|задымлен|дымит|дымится|тлеет|тлеют|воспламен/u)
    || (has(t, /(?<![\p{L}])(?:дым|дыма|дымом|дыму)(?![\p{L}])/u) && !has(t, w.BENIGN_SMOKE) && !(has(t, /датчик|извещател|сигнализ/u) && !has(t, /сработал|орет|тревог/u)))
    || (has(t, /горит|горят|загорел|загорает|полыхает/u) && has(t, w.BURNABLE) && !has(t, w.BENIGN_BURNING))
    || has(t, /запах гар|пахнет гар|гарью|горелым|паленым/u)
    || near(t, /искр|коротк|замыкан/u, /дым|гар[ьи]|пламя|огон|тлеет|горит/u, 30);
  if (!hit) return false;
  const joking = has(t, w.FIGURATIVE_PLACE) || (has(t, w.LAUGH) && !has(t, w.BURNABLE));
  const steamOnly = has(t, /кипят|пар(?![\p{L}])|пара(?![\p{L}])|паром/u) && !has(t, /пожар|горит|гар/u);
  return !joking && !steamOnly;
}

function burst(n: string): boolean {
  const loud = has(n, /грохот|грохнул|хлопок|взрыв|взорв|бабах|рвануло/u);
  const hotJet = has(n, /кипяток|кипят|горяч|струей|хлещет|фонтан|бьет|паром|пар(?![\p{L}])|обжиг|ошпар/u);
  const scalding = has(n, /кипяток|кипятком|ошпар|пар валит|пар везде|паром заволокло|все в пару/u)
    && has(n, /хлещет|бьет|фонтан|льется|течет|прорвал|прорыв|валит|везде|заволокло|в пару/u);
  return (loud && has(n, w.PLUMBING) && hotJet && !has(n, w.BENIGN_EXPLOSION)) || scalding;
}

function explosion(t: string): boolean {
  const bang = has(t, /взрыв|взорв|рвануло|бабахнуло/u)
    || near(t, /хлопок|грохот/u, /газ|кухн|подъезд|квартир|дом(?![\p{L}])|доме|плит|баллон|котел/u);
  const joking = has(t, w.FIGURATIVE_PLACE) || (has(t, w.LAUGH) && !has(t, /газ|баллон|плит|котел|котл/u));
  // «Взорвало трубу, пахнет газом» — прорыв и газ, а не взрыв газа.
  return bang && !joking && !has(t, w.BENIGN_EXPLOSION) && !(has(t, w.PLUMBING) && !has(t, /газ(?!ом(?![\p{L}]))|баллон|плит/u));
}

/**
 * Все виды опасности в тексте, от самого опасного: готовые обороты (hazard-words.ts) и признаки по смыслу (signs.ts). Текст — как написан:
 * по запятым видно, что «розетка не работает, кран капает» — о разном.
 */
export function detectHazards(text: string): Exclude<HazardKind, 'reported'>[] {
  const n = withoutDenied(normalize(text));
  if (n.length < 4) return [];
  const t = n.replace(w.THREAT_VERBS, ' ');
  const checks: [Exclude<HazardKind, 'reported'>, (s: string) => boolean, string][] = [
    ['gas', (s) => has(s, w.GAS_SMELL), n],
    ['carbon_monoxide', carbonMonoxide, n],
    ['trapped', trapped, n],
    ['medical', medical, n],
    ['fire', fire, t],
    ['burst', burst, n],
    ['explosion', explosion, t],
    // Застряли в лифте без призыва о помощи: памятка, как в старом боте (общие правила выше — раньше, как там).
    ['lift_trapped', (s) => has(s, w.LIFT_TRAPPED), n],
  ];
  const joking = has(n, w.FIGURATIVE_PLACE);
  const found = new Set([...checks.filter(([, check, s]) => check(s)).map(([kind]) => kind), ...signsIn(text).filter((k) => !joking || (k !== 'fire' && k !== 'explosion'))]);
  return withoutTwins(KINDS.filter((k) => found.has(k)));
}

/** Самый опасный вид в тексте или null. */
export function detectHazard(text: string): Exclude<HazardKind, 'reported'> | null {
  return detectHazards(text)[0] ?? null;
}
