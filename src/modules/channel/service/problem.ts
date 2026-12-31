// Вид неисправности по словам жителя. Один вид — уверенно; несколько или ни одного — вид не определён (решит диспетчер).
// Текст можно давать как есть: по запятым видно, что «запах газа устранили, дверь скрипит» — о двери.
import { detectHazard, namesDanger } from './hazard.ts';
import { hintsTrouble, saidDangers } from '../../hazard/index.ts';
import { normalize } from './text.ts';
import { ALL_CLEAR, ALL_CLEAR_CONTRAST, PROBLEM_CUES, PROBLEM_KINDS, type ProblemKind } from './problem-words.ts';

export type { ProblemKind } from './problem-words.ts';

const WATER_KINDS = new Set<ProblemKind>(['no_hot_water', 'no_water']);
const METERS = /водосчетчик\p{L}*|счетчик\p{L}*\s+(?:на\s+)?(?:(?:холодн|горяч)\p{L}*\s+)?(?:вод\p{L}*|хвс|гвс)/gu;

const PIPE = /(?<![\p{L}])(?:труб|стояк|батаре|радиатор|кран)/u;

function matches(text: string): ProblemKind[] {
  const n = normalize(text);
  const noMeters = n.replace(METERS, ' ');
  const danger = new Set<string>(saidDangers(text));
  // «Взорвало стояк», «лопнула батарея»: прорыв узнали правила опасности, а вид — тот же, что у «прорвало трубу».
  const ruptured = (danger.has('burst') || danger.has('flood')) && !danger.has('electricity') && PIPE.test(n);
  const named = (k: ProblemKind) => (k === 'pipe_leak' && ruptured) || (k === 'gas' || k === 'explosion' ? danger.has(k) : PROBLEM_KINDS[k].re.test(WATER_KINDS.has(k) ? noMeters : n));
  const out = (Object.keys(PROBLEM_KINDS) as ProblemKind[]).filter(named);
  const drop = (k: ProblemKind) => out.includes(k) && out.splice(out.indexOf(k), 1);
  if (out.includes('no_hot_water') && out.includes('no_water')) drop(/холодн|хвс/u.test(n) ? 'no_hot_water' : 'no_water');
  if (out.includes('no_heating') && out.includes('weak_heating')) drop('no_heating');
  if (out.includes('stairway_light') && out.includes('no_electricity')) drop('stairway_light');
  if (out.includes('gas') && out.includes('explosion')) drop('gas');
  return out;
}

/** «Вода уже есть», «всё починили» — не жалоба. Если рядом другая неисправность или опасность — жалоба. */
export function isAllClear(text: string): boolean {
  const n = normalize(text);
  if (!ALL_CLEAR.test(n) || ALL_CLEAR_CONTRAST.test(n) || namesDanger(text)) return false;
  return matches(n.replace(new RegExp(ALL_CLEAR.source, 'gu'), ' ')).length === 0;
}

/** Все виды неисправностей в тексте. «Всё починили» — ни одного. */
export function faultKinds(text: string): ProblemKind[] {
  return isAllClear(text) ? [] : matches(text);
}

/** Вид неисправности или null, если не определён или их несколько. */
export function problemKind(text: string): ProblemKind | null {
  const found = faultKinds(text);
  return found.length === 1 ? found[0]! : null;
}

/** Похоже на описание неисправности (вид может быть не определён). Слова об опасности — всегда: «пожар», «дымит». */
export function looksLikeProblem(text: string): boolean {
  const n = normalize(text);
  return !isAllClear(text) && (matches(text).length > 0 || PROBLEM_CUES.test(n) || detectHazard(text) !== null || hintsTrouble(text));
}

export function kindTitle(kind: ProblemKind | null): string {
  return kind ? PROBLEM_KINDS[kind].title : 'Обращение жителя';
}

/** Спрашивать ли про опасность: протечки, электрика, хлопки — да; нет воды, отопление, лифт — нет. Вид не определён — спрашиваем. */
export function asksHazard(kind: ProblemKind | null): boolean {
  return kind ? PROBLEM_KINDS[kind].ask : true;
}
