// Житель пишет о поданной заявке своими словами, без кнопок (без базы): просит её отменить, ставит оценку, рассказывает, как поработали.
// Раньше такие слова становились новой заявкой или ответом «Не понял вас».
import { parse } from './absorb.ts';
import { continuesDanger, namesDanger } from './hazard.ts';
import { problemKind } from './problem.ts';
import { btn } from './replies.ts';
import { TT } from './talk-replies.ts';
import { looksLikeQuestion } from './text.ts';
import type { DialogState, MyRequest, Outcome, Ports } from './types.ts';

const words = (n: number) => `(?:\\s+\\p{L}+){0,${n}}\\s+`;
const REQUEST = '(?:заявк|обращени|вызов)\\p{L}*';
const CANCEL = '(?:отмен(?:ите|и|ить|яйте|яю|яем|яется)|сним(?:ите|и)|снять|закро(?:йте|й)|закрыть|удал(?:ите|и|ить)|аннулир\\p{L}+)';
const NOT_NEEDED = '(?:уже\\s+|больше\\s+)?не\\s*(?:актуальн\\p{L}*|нужн\\p{L}*|надо|требуется)';
const S = '(?<![\\p{L}])';
const E = '(?![\\p{L}])';
const ASKS_CANCEL = new RegExp(`${S}${CANCEL}${words(3)}${REQUEST}|${S}${REQUEST}${words(3)}(?:${CANCEL}|${NOT_NEEDED})${E}`, 'u');
/** Слово «заявка» не названо: понятно, только если заявка в работе есть. */
const DONE_OURSELVES = new RegExp(
  `${S}(?:сами\\s+(?:уже\\s+)?(?:все\\s+)?(?:сделали|починили|справились|исправили|устранили|разобрались)|(?:сделали|починили|справились|исправили|устранили|разобрались)\\s+сами|`
  + `(?:мастер\\p{L}*|сантехник\\p{L}*|электрик\\p{L}*|слесар\\p{L}*|приезжать|приходить)\\s+(?:уже\\s+|больше\\s+)?не\\s*(?:нуж\\p{L}+|надо|требуется))${E}|^(?:это\\s+)?(?:уже|больше)\\s+не\\s*(?:актуальн\\p{L}*|нужн\\p{L}*|надо)$`, 'u');
/** «Не отменяйте заявку», «почему отменили» — не просьба отменить. */
const KEEP = new RegExp(`${S}не\\s+(?:отмен|снима|закрыв|удал)|^(?:почему|зачем|кто|как)${E}`, 'u');

export const asksCancel = (n: string): boolean => !KEEP.test(n) && ASKS_CANCEL.test(n);
const doneOurselves = (n: string): boolean => !KEEP.test(n) && DONE_OURSELVES.test(n);

/** К какой заявке отнести слова. Начата ещё и новая — её можно отменить той же кнопкой, что и всегда. */
export function askWhich(state: DialogState, open: MyRequest[], text: string, photos: string[]): Outcome {
  const { text: said, buttons } = TT.pickRequest(open.slice(0, 5));
  const own = state.draft ? [[btn('Отменить начатую заявку', 'drop')]] : [];
  return { state: { ...state, held: { text, photos } }, replies: [{ text: said, buttons: [...buttons.slice(0, -1), ...own, ...buttons.slice(-1)] }] };
}

/** drop — отменить только черновик; number — слова в эту заявку; ask — спросить, в какую; null — не об отмене. */
export type CancelTarget = 'drop' | { number: number } | { ask: MyRequest[] } | null;

/**
 * Поданную заявку отменяет только диспетчер, поэтому просьба уходит к нему словами жителя. Опасность разбирается своим порядком.
 * Заявка об опасности, по которой бот ещё спрашивает, примет эти слова сама (alarm.ts).
 */
export function cancelTarget(state: DialogState, raw: string, n: string, mine: MyRequest[], open: MyRequest[]): CancelTarget {
  if (namesDanger(raw) || state.draft?.number !== undefined) return null;
  const clear = asksCancel(n);
  if (!clear && (state.draft || problemKind(raw) || !doneOurselves(n))) return null;
  const named = /(?:^|\s)(?:номер\s+|n\s*)?(\d{1,7})(?!\d)/u.exec(n);
  const same = named && open.find((r) => r.number === Number(named[1]));
  if (same) return { number: same.number };
  // Назвал завершённую: «уже завершена» скажет обычное дополнение.
  if (named && mine.some((r) => r.number === Number(named[1]))) return { number: Number(named[1]) };
  if (open.length === 0) return state.draft ? 'drop' : null;
  return open.length === 1 && !state.draft ? { number: open[0]!.number } : { ask: open };
}

const SCORE = /^(?:(?:оценка|оценку|ставлю|ставим|поставлю|на)\s+)*([1-5]|один|два|три|четыре|пять|двойка|тройка|четверка|пятерка|отлично)(?:\s+(?:балл\p{L}*|звезд\p{L}*|с плюсом|спасибо|большое|огромное))*$/u;
const SCORE_WORD: Record<string, number> = { один: 1, два: 2, двойка: 2, три: 3, тройка: 3, четыре: 4, четверка: 4, пять: 5, пятерка: 5, отлично: 5 };

export function scoreIn(n: string): number | null {
  const m = SCORE.exec(n);
  return m ? (SCORE_WORD[m[1]!] ?? Number(m[1])) : null;
}

const WORKED = new RegExp(`${S}(?:пришл[иа]|пришел|приходил\\p{L}*|приехал\\p{L}*|приезжал\\p{L}*|(?:с|по|от|до|пере)?делал\\p{L}*|починил\\p{L}*|чинил\\p{L}*|отремонтировал\\p{L}*|исправил\\p{L}*|устранил\\p{L}*|заменил\\p{L}*|поменял\\p{L}*|`
  + `оставил\\p{L}*|убрал\\p{L}*|ушл[иа]|ушел|наследил\\p{L}*|намусорил\\p{L}*|нахамил\\p{L}*|нагрубил\\p{L}*|халтур\\p{L}*)${E}`, 'u');
const JUDGED = new RegExp(`${S}(?:не\\s*довол\\p{L}+|довол\\p{L}+|претензи\\p{L}*|молодц\\p{L}*|качеств\\p{L}*|(?:хорошо|плохо|ужасно|отлично|нормально|быстро)\\s+(?:\\p{L}+\\s+)?(?:сработал|поработал)\\p{L}*)${E}|^(?:спасибо\\s+)?(?:все\\s+)?(?:очень\\s+)?(?:хорошо|плохо|ужасно|нормально|супер|отлично)(?:\\s+спасибо)?$`, 'u');
/** О соседях и о других службах пишут теми же словами, но это не отзыв о работе. */
const OTHERS = /сосед|жильц|квартирант|хулиган|квитанц|перерасчет|начисл|показани/u;
const BAD = new RegExp(`${S}(?:не|но|а|ни|только|плох\\p{L}*|ужас\\p{L}*|гряз\\p{L}*|мусор\\p{L}*|халтур\\p{L}*|претенз\\p{L}*|нахамил\\p{L}*|нагрубил\\p{L}*|наследил\\p{L}*|намусорил\\p{L}*|опять|снова)${E}|недовол`, 'u');

/** Диспетчеру есть что сделать. «Спасибо, всё хорошо» остаётся в переписке, но ответа не ждёт. */
export const wantsAnswer = (n: string): boolean => BAD.test(n);

/** Рассказ о том, как поработали. Понятная неисправность, другой адрес и вопрос — обычный приём. */
async function isFeedback(ports: Ports, raw: string, n: string): Promise<boolean> {
  if ((!WORKED.test(n) && !JUDGED.test(n)) || OTHERS.test(n)) return false;
  if (looksLikeQuestion(raw) || problemKind(raw)) return false;
  return (await parse(ports, raw)).houses.length === 0;
}

/** Заявку только что выполнили, бот просил оценить. number и score — нажать оценку за жителя; saved — слова записаны. */
export async function afterDone(ports: Ports, state: DialogState, raw: string, n: string, photos: string[]): Promise<{ number: number; score: number } | Outcome | null> {
  if (state.draft || state.step !== 'idle' || namesDanger(raw) || continuesDanger(raw)) return null;
  const score = photos.length === 0 ? scoreIn(n) : null;
  if (score === null && !(await isFeedback(ports, raw, n))) return null;
  const number = await ports.lastDone();
  if (number === null) return null;
  if (score !== null) return { number, score };
  await ports.feedback(number, { text: raw, photos }, wantsAnswer(n));
  return { state, replies: [TT.rateSaved] };
}
