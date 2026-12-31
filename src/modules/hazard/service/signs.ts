// Признаки опасности по смыслу: предмет + что с ним происходит + где. Слова — в lexicon.ts, соседство — в words-near.ts.
// Сомнение решается в пользу тревоги; безобидное («курят на балконе», «штукатурка осыпается») названо в самих правилах.
import type { HazardKind } from './hazard.ts';
import { Words } from './words-near.ts';

type Rule = (w: Words) => boolean;

/** Свистит или шипит кран, труба или шланг, и что-то говорит о газе: рядом плита, труба жёлтая или чем-то пахнет. Запах воды и сырости не в счёт. */
const gasWhistle = (w: Words): boolean => w.near(['whistles', 'hisses'], ['handle'], 5)
  && (w.near(['whistles', 'hisses'], ['gasThing'], 4) || w.near(['yellow'], ['handle'], 1)
    || (w.near(['handle', 'whistles', 'hisses'], ['stinks'], 5) && !w.has('plainSmell') && !w.near(['stinks'], ['water'], 2)));

const gas: Rule = (w) => gasWhistle(w) || w.near(['gas'], ['smell'], 8) || (w.has('gassed') && !w.near(['gassed'], ['test', 'sensor'], 3)) || (w.near(['gas'], ['broke'], 3) && w.has('pipe', 'gas') && !w.has('smoke'))
  || w.near(['gas'], ['fills'], 2) || (w.near(['sensor'], ['gas'], 4) && w.near(['alarmed'], ['gas'], 3) && !w.has('test')) || w.into(['gasFlows'], ['gasThing', 'heater', 'pipe'], 4) && w.near(['gas'], ['gasFlows'], 2) || (w.near(['gas'], ['gasFlows'], 2) && w.has('sick', 'whole', 'heater')) || w.near(['gas'], ['leaks'], 5) || w.near(['gas'], ['overLimit'], 5) || (w.near(['gasThing'], ['smell', 'leaks'], 4) && !w.has('burnt', 'smoke', 'burning', 'handle') && (w.has('gas', 'leaks') || w.near(['smell'], ['gasThing'], 5) && !w.has('structure')))
  || w.nearNo(['gas'], ['shuts'], 4);

const carbonMonoxide: Rule = (w) => {
  const ill = w.has('sick', 'dizzy') || w.near(['head'], ['aches'], 3) || (w.near(['person'], ['badly'], 4) && w.has('draft'));
  const sensor = w.near(['sensor'], ['alarmed'], 6) && w.has('co', 'coMark') && !w.has('test');
  const smoky = w.near(['smoke'], ['heater'], 3) && (ill || w.near(['draft'], ['reversed'], 3));
  const people = (ill && w.near(['heater'], ['sick', 'head', 'dizzy', 'badly'], 25)) || (w.near(['heater'], ['mind'], 12) && w.has('person')) || w.near(['burnProducts'], ['sick'], 3);
  const draft = w.near(['draft'], ['reversed'], 3) && (ill || w.has('co'));
  const named = w.has('co') && (!w.has('sensor') || ill || w.near(['alarmed'], ['co'], 3)) && !w.has('test');
  return sensor || smoky || people || draft || named;
};

const fire: Rule = (w) => {
  // Сам датчик дыма — не дым: важно, что он сработал.
  const sensor = w.near(['sensor'], ['smoke'], 2);
  const smoking = w.has('smoke') && !w.has('benignSmoke') && (!sensor || (w.near(['sensor'], ['alarmed'], 4) && !w.has('test')));
  const flame = w.has('flame') && !w.has('benignFire', 'benignSmoke');
  const burning = w.near(['burning'], ['burnable'], 5) && !w.has('benignFire');
  return smoking || flame || burning || (w.near(['burnt'], ['smell', 'burnable'], 5) && !w.has('benignSmoke'));
};

const electricity: Rule = (w) =>
  w.near(['spark'], ['electric', 'powerLine'], 7) || w.near(['current'], ['shocks'], 3) || w.near(['shocks'], ['body'], 4) && w.has('electric', 'current')
  || w.near(['powerLine'], ['bare'], 5) || w.nearNo(['powerLine'], ['insulation'], 3) || w.near(['bare'], ['hangs'], 3) && w.has('powerLine')
  || w.near(['melts'], ['electric', 'insulation'], 4);

const electricWater: Rule = (w) => !w.has('readings') && (w.into(['flows', 'water'], ['electric'], 8) || w.into(['electric'], ['water'], 7) || w.near(['flows', 'water'], ['electricRoom'], 6) || w.near(['wet'], ['electric', 'panel'], 3) || w.near(['water', 'flows'], ['panel'], 3) || (w.into(['flows'], ['meters'], 6) && w.has('electric')));

const collapse: Rule = (w) => {
  if (w.near(['collapse'], ['structure'], 6)) return !w.near(['finish'], ['collapse'], 2);
  if (w.near(['imminent', 'threat'], ['structure'], 5) && w.has('weakFall', 'drops', 'sways', 'collapse', 'imminent') && w.has('collapse', 'weakFall')) return true;
  if (w.near(['structure'], ['sways'], 3) && w.has('spark', 'collapse', 'imminent')) return true;
  if (w.near(['structure'], ['hangs'], 4) && w.has('ground', 'passers') && !w.has('overhead')) return true;
  return w.near(['weakFall'], ['structure'], 4) && !w.has('finish') && !w.near(['person'], ['weakFall'], 2);
};

const falling: Rule = (w) => {
  if (w.has('weather')) return false;
  const loose = w.near(['overhead', 'height'], ['sways'], 7) || (w.near(['overhead', 'height'], ['holdsBy'], 9) && w.has('hangs', 'drops'));
  const drops = w.near(['overhead'], ['drops'], 6) && (w.has('height', 'passers') || w.near(['heavy'], ['drops'], 6));
  const soon = w.near(['imminent', 'threat'], ['overhead', 'heavy', 'tree'], 6) && w.has('drops', 'sways', 'hangs', 'weakFall');
  return (loose || drops || soon || (w.near(['tree'], ['drops', 'sways'], 5) && w.has('passers', 'powerLine', 'structure'))) && !(w.has('finish') && !w.has('height', 'passers'));
};

/** «Взорвало стояк» — прорыв трубы, а не взрыв: вода, а горячая — ошпарит. Газовая труба, котёл и баллон — взрыв. */
const pipeRupture = (w: Words): boolean => (w.near(['ruptured'], ['pipe', 'hot'], 4) || w.near(['blast'], ['pipe', 'hot'], 1))
  && !w.has('benignBoom', 'batteryCell') && !w.near(['ruptured', 'blast'], ['gas', 'gasThing', 'heater'], 2) && !w.near(['chatter'], ['ruptured'], 1);

/** Свистит вода или пар — вырвалось под напором. Свистит сам кран, труба или батарея — шум, а не авария. */
const jet = (w: Words): boolean => w.near(['whistles'], ['escapes'], 2);

const burst: Rule = (w) => (jet(w) && w.has('hot', 'boiling')) || (pipeRupture(w) && w.near(['ruptured', 'blast'], ['hot'], 6)) || w.near(['hotWater'], ['floods'], 3) || w.near(['hot'], ['strongFlow'], 8) || w.near(['boiling'], ['flows', 'pipe'], 4) || w.near(['boiling', 'hot'], ['hurt'], 6);

const flood: Rule = (w) => {
  if (w.near(['strongFlow'], ['test'], 2)) return false;
  if (w.has('sewer')) return w.near(['water'], ['volume'], 5);
  if (w.near(['floods'], ['below'], 3) && !w.near(['floods'], ['burnProducts'], 1)) return true;
  if (w.near(['water'], ['whole'], 4) && !w.has('gone')) return true;
  return pipeRupture(w) || jet(w) || w.near(['pipe', 'water', 'flows'], ['strongFlow'], 6) || w.near(['water', 'flows'], ['volume'], 6) || w.near(['floodAll'], ['many'], 2) && w.has('pipe', 'strongFlow', 'volume');
};

const lift: Rule = (w) => {
  if (!w.has('lift') || w.has('benignSmoke')) return false;
  if (w.near(['we'], ['stuck'], 3) || (w.has('we') && w.has('inside')) || w.near(['lift'], ['cries'], 4) || w.nearNo(['liftCab'], ['getOut'], 4)) return true;
  if (w.has('stuck', 'inside') && w.has('person', 'group') && w.has('inside', 'cries')) return true;
  const inCab = w.near(['liftCab'], ['stuck', 'sits', 'cries', 'getOut', 'shut', 'group'], 6) || w.near(['liftCab'], ['person'], 3);
  const withPeople = w.near(['lift'], ['person', 'group'], 6) && w.has('stuck', 'inside', 'sits', 'cries', 'getOut');
  const closed = w.nearNo(['liftCab'], ['responds'], 6) && w.has('person', 'inside', 'alone', 'group');
  return inCab || withPeople || closed || w.near(['lift'], ['inside'], 6);
};

const medical: Rule = (w) => {
  const still = w.nearNo(['lies', 'person'], ['responds'], 7) && w.has('lies', 'unwell');
  const faint = w.nearNo(['person', 'lies'], ['mind'], 5) || (w.nearNo(['person'], ['moves'], 6) && !w.has('lift', 'steps'));
  if (w.near(['person'], ['beaten'], 4) || (w.near(['person'], ['outside'], 5) && w.has('edge'))) return true;
  if (w.near(['person', 'falls'], ['edge'], 5) && w.near(['person'], ['falls'], 3) && !w.has('overhead')) return true;
  if (w.nearNo(['person'], ['responds'], 6) && w.has('hail')) return true;
  return still || faint || w.near(['person', 'lies'], ['unwell'], 6) || w.near(['person'], ['hurt'], 8) || w.near(['person'], ['shocks'], 4) && w.has('current')
    || w.near(['person', 'cries'], ['falls'], 4) && w.has('hole', 'cries');
};

const trapped: Rule = (w) => {
  if (w.has('lift')) return false;
  const child = w.has('child') && w.has('shut') && (w.has('alone', 'cries') || w.hasNo('responds'));
  if (w.has('person') && w.has('cries') && w.hasNo('responds')) return true;
  if (w.nearNo(['shut'], ['getOut'], 8) || w.near(['person'], ['trappedIn'], 3) || (w.has('help') && w.has('knock', 'cries'))) return true;
  if (w.has('person') && w.hasNo('seen') && w.hasNo('responds')) return true;
  return child || w.near(['person'], ['cries'], 6) && (w.has('shut', 'help', 'hole') || w.hasNo('responds')) || w.near(['person'], ['help'], 5) && w.has('sits', 'cries', 'shut');
};

const explosion: Rule = (w) => {
  if (w.has('benignBoom')) return false;
  const place = w.near(['bang'], ['gasPlace'], 6) || (!pipeRupture(w) && w.near(['boom'], ['gasPlace'], 6));
  return (w.has('boom') && !w.near(['boom'], ['pipe'], 3) && !pipeRupture(w)) || w.near(['bang', 'boom'], ['damage'], 6) || place;
};

const openShaft: Rule = (w) => {
  if (w.has('roofHatch')) return false;
  if (w.names('hole') && w.has('openWide') && w.has('ground', 'passers')) return true;
  if (w.near(['soil'], ['sinks'], 2) && !w.has('structure')) return true;
  if (w.has('ditch') && w.hasNo('fenced')) return true;
  if (w.near(['cover'], ['openWide', 'weakFall', 'broken'], 5) && w.has('castIron', 'hole')) return true;
  if (w.near(['gap', 'hole'], ['falls', 'person'], 5) && w.has('ground', 'openWide', 'gap') && w.has('hole')) return true;
  if (w.has('lift') && w.hasNo('cabGone') && w.has('openWide', 'gap', 'damage')) return true;
  if (w.near(['gap'], ['ground'], 4) && w.has('gap', 'hole')) return true;
  return w.near(['hole'], ['openWide'], 5) || w.near(['cover'], ['gone'], 4) && w.has('hole', 'gap') || w.nearNo(['hole', 'gap'], ['cover'], 5)
    || w.nearNo(['hole'], ['shuts'], 5) || w.near(['lift', 'hole'], ['openWide'], 5) && w.hasNo('cabGone') || w.near(['hole'], ['gap'], 6) && w.has('lift', 'hole') && w.hasNo('shuts');
};

const RULES: [Exclude<HazardKind, 'reported'>, Rule][] = [
  ['gas', gas], ['carbon_monoxide', carbonMonoxide], ['trapped', trapped], ['medical', medical], ['fire', fire], ['collapse', collapse],
  ['electric_water', electricWater], ['electricity', electricity], ['burst', burst], ['explosion', explosion], ['falling', falling],
  ['open_shaft', openShaft], ['flood', flood], ['lift_trapped', lift],
];

/** Одно событие — одна опасность: кипяток из прорванной трубы не ещё и «сильно топит». Остаётся вид, который говорит точнее. */
const SAME_EVENT: [kept: HazardKind, dropped: HazardKind][] = [['burst', 'flood'], ['collapse', 'falling'], ['electric_water', 'electricity']];

/** Без видов, которые называют то же событие второй раз. */
export const withoutTwins = <K extends HazardKind>(kinds: K[]): K[] =>
  kinds.filter((k) => !SAME_EVENT.some(([kept, dropped]) => k === dropped && (kinds as HazardKind[]).includes(kept)));

/** Виды опасности, которые видны по смыслу слов. */
export function signsIn(text: string): Exclude<HazardKind, 'reported'>[] {
  const w = new Words(text);
  return w.list.length ? RULES.filter(([, rule]) => rule(w)).map(([kind]) => kind) : [];
}

/**
 * Слова о происшествии без ясной опасности: «в подвале темно и что-то капает», «крышку кто-то унёс». Тревоги по ним нет, но бот обязан принять
 * такое сообщение как жалобу и спросить, есть ли опасность, а не ответить «не понял».
 */
export function hintsTrouble(text: string): boolean {
  return new Words(text).has(
    'smell', 'leaks', 'smoke', 'flame', 'burnt', 'spark', 'current', 'bare', 'melts', 'sick', 'dizzy', 'flows', 'strongFlow', 'boiling', 'floods', 'whistles', 'collapse', 'weakFall', 'drops', 'sways',
    'lies', 'unwell', 'hurt', 'cries', 'help', 'stuck', 'trappedIn', 'boom', 'bang', 'damage', 'hole', 'openWide', 'broken', 'threat', 'imminent', 'overhead', 'cover', 'alarmed', 'beaten',
  );
}
