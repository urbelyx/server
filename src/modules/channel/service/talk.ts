// Разговор вокруг поданной заявки (без базы): дополнить, ответить на вопрос сотрудника, приложить фото,
// попросить связаться, оценить, узнать своё ЖЭУ. Черновик новой заявки при этом не теряется.
import { afterDone, askWhich, cancelTarget } from './about-done.ts';
import { parse, type Parsed } from './absorb.ts';
import { faultBeside } from './fault-beside.ts';
import { advance } from './flow.ts';
import { continuesDanger, detectHazard, namesDanger, type HazardKind } from './hazard.ts';
import { intentOf, type Intent } from './intent.ts';
import { looksLikeProblem, problemKind } from './problem.ts';
import { T } from './replies.ts';
import { openRequests, serviceReply, TT } from './talk-replies.ts';
import { looksLikeQuestion, normalize } from './text.ts';
import { emptyDraft, type AddResult, type Clarification, type DialogState, type HouseRef, type Outcome, type Ports, type RequestAddition, type RequestPlace, type Resident, type Step } from './types.ts';

const HOUR = 3_600_000;
const TALK_STEPS = new Set<Step>(['note', 'rate_comment', 'jeu']);
export const PHOTO_LIMIT = 10;
/** Обращение только что закрыто отключением: следующие слова жителя — ещё о нём. */
export const afterOutage = (number: number) => ({ number, until: until(HOUR), outage: true });
/** Сколько ждём ответа жителя на вопрос сотрудника. */
export const ASK_MS = 3 * 24 * HOUR;
const until = (ms: number) => new Date(Date.now() + ms).toISOString();
const live = (iso: string | undefined) => Boolean(iso && Date.parse(iso) > Date.now());
/** Житель часто дописывает следом: ещё час его слова идут в эту же заявку. */
export const nextHour = (number: number) => ({ number, until: until(HOUR) });
/** Сколько бот ждёт уточнений по заявке об опасности. Потом сообщение жителя — новый разговор, сама заявка остаётся у диспетчера. */
const RAISED_MS = 24 * HOUR;
const forgotten = (s: DialogState) => Boolean(s.draft?.raisedAt && Date.parse(s.draft.raisedAt) + RAISED_MS < Date.now());

/** Выйти из дополнения, оценки или поиска ЖЭУ: вернуться туда, где был черновик. */
export function leaveTalk(state: DialogState): DialogState {
  if (!TALK_STEPS.has(state.step)) return state;
  return { ...state, step: state.draft ? (state.talk?.back ?? 'problem') : 'idle', talk: undefined };
}

/** Шаг, на который житель давно не ответил, забывается: новое сообщение — новый разговор. */
export function dropStale(given: DialogState): DialogState {
  const state = forgotten(given) ? { ...leaveTalk(given), step: 'idle' as const, draft: null } : given;
  const s = TALK_STEPS.has(state.step) && !live(state.talk?.until) ? leaveTalk(state) : state;
  if (s.clarify && !live(s.clarify.until)) return dropStale({ ...s, clarify: undefined });
  return s.ask && !live(s.ask.until) ? { ...s, ask: undefined } : s;
}

/** Следующее сообщение жителя уйдёт в уже поданную заявку — помощник (ИИ) для него не нужен. */
export function skipsAssistant(state: DialogState): boolean {
  const s = dropStale(state);
  return TALK_STEPS.has(s.step) || Boolean((s.ask || s.clarify) && !s.draft) || s.draft?.number !== undefined;
}

function enter(state: DialogState, step: Step, number: number, closed = false): DialogState {
  const s = leaveTalk(state);
  return { ...s, step, talk: { number, back: s.step, until: until(HOUR), ...(closed ? { closed } : {}) } };
}

const REASON = { closed: TT.requestClosed, none: () => TT.requestUnknown };

/** Дом, названный в самих словах об опасности, важнее дома прежней заявки. */
async function placeOf(ports: Ports, old: number, text: string): Promise<RequestPlace | null> {
  const known = await ports.requestPlace(old);
  const p = await parse(ports, text);
  const house = p.houses.length === 1 ? p.houses[0]! : null;
  if (!house || house.houseId === known?.house.houseId) return known;
  return { house, flat: p.flat, phone: p.phone ?? known?.phone ?? null };
}

/**
 * Об опасности написали к заявке, которую уже закрыли. Терять это нельзя, а ждать, пока человек ответит на вопросы, опасно:
 * адрес известен из прежней заявки, новая уходит сразу. Дом неизвестен — обычный приём новой заявки.
 */
export async function dangerAsNew(ports: Ports, state: DialogState, old: number, a: RequestAddition): Promise<Outcome> {
  const s: DialogState = { ...leaveTalk(state), ask: undefined };
  const place = await placeOf(ports, old, a.text);
  // «Опять пахнет» понятно только рядом с прежней заявкой: новая на неё ссылается.
  const problem = namesDanger(a.text) ? a.text : `К заявке №${old}: ${a.text}`;
  const said = { problem, kind: problemKind(a.text), photos: a.photos, hazard: 'yes' as const };
  if (!place) {
    const whole = s.draft?.problem ? `${s.draft.problem}. ${problem}` : problem;
    const draft = { ...withPhotos(s, a.photos), problem: whole, kind: said.kind ?? s.draft?.kind ?? null, hazard: 'yes' as const };
    return advance({ ...s, draft }, { phone: null, lastAddress: null }, [TT.requestClosed(old)]);
  }
  const { number } = await ports.submit({ ...emptyDraft(), ...said, ...place }, s.seq + 1);
  // Дописанное следом относится уже к новой заявке.
  const next: DialogState = { ...s, seq: s.seq + 1, ask: nextHour(number) };
  return { state: next, replies: [TT.dangerAsNew(old, number, place.house.text)] };
}

/** Опасность в словах к завершённой заявке. */
const isNewDanger = (r: AddResult, text: string) => r === 'danger' || (r === 'closed' && namesDanger(text));

/** place — вместе со словами житель назвал дом заявки, у которой адреса ещё не было. */
async function add(ports: Ports, state: DialogState, number: number, a: RequestAddition, place?: Clarification): Promise<Outcome> {
  const r = await (place ? ports.clarify(number, place) : ports.addToRequest(number, a));
  return isNewDanger(r, a.text) ? dangerAsNew(ports, state, number, a) : noted(state, number, a, r);
}

/** Что ответить на дописанное и куда пойдут следующие слова. */
function noted(state: DialogState, number: number, a: RequestAddition, r: AddResult): Outcome {
  const s = leaveTalk(state);
  if (r === 'closed' || r === 'none') return { state: { ...s, ask: undefined }, replies: [REASON[r](number)] };
  if (r === 'noted') return { state: { ...s, ask: afterOutage(number) }, replies: [TT.outageNoted(number)] };
  const next: DialogState = { ...s, ask: nextHour(number) };
  if (r === 'returned') return { state: next, replies: [TT.outageReturned(number, namesDanger(a.text))] };
  if (r === 'asked') return { state: next, replies: [TT.outageAsked(number)] };
  if (a.kind === 'call_request') return { state: next, replies: [r === 'already' ? TT.callAlready(number) : TT.callAsked(number)] };
  return { state: next, replies: [TT.added(number, Boolean(s.draft))] };
}

/**
 * «Дополнить» нажали у завершённой, и об этом уже сказано: слова об опасности — новая заявка по её адресу,
 * остальное разбирается как обычное сообщение.
 */
async function toClosed(ports: Ports, state: DialogState, a: RequestAddition): Promise<Outcome | null> {
  const { number } = state.talk!;
  const r = await ports.addToRequest(number, a);
  if (isNewDanger(r, a.text)) return dangerAsNew(ports, state, number, a);
  return r === 'closed' || r === 'none' ? null : noted(state, number, a, r);
}

/**
 * «Опять пахнет», «запах ещё чувствуется»: опасность видна только рядом с недавней заявкой, где её уже называли. Неисправность, понятная
 * сама по себе, и другой дом (в сообщении или в черновике) — обычный приём.
 */
export async function dangerAgain(ports: Ports, state: DialogState, text: string): Promise<{ number: number; kind: HazardKind } | null> {
  if (!continuesDanger(text) || (problemKind(text) && !namesDanger(text))) return null;
  const near = await ports.dangerNear(text);
  if (!near) return null;
  const known = (await ports.requestPlace(near.number))?.house.houseId;
  const { houses } = await parse(ports, text);
  const named = houses.length > 0 ? houses : state.draft?.house ? [state.draft.house] : [];
  return named.some((h) => h.houseId !== known) ? null : near;
}

/** Такие слова без кнопок — в ту же заявку, адрес не спрашиваем. */
export async function knownDanger(ports: Ports, state: DialogState, text: string, photos: string[]): Promise<Outcome | null> {
  const near = await dangerAgain(ports, state, text);
  return near && add(ports, state, near.number, { kind: 'message', text, photos });
}

async function askHouse(ports: Ports, state: DialogState): Promise<Outcome> {
  return { state: enter(state, 'jeu', 0), replies: [TT.askServiceAddress] };
}

async function showService(ports: Ports, state: DialogState, houses: HouseRef[]): Promise<Outcome> {
  const items = [];
  for (const house of houses.slice(0, 3)) items.push({ house, service: await ports.houseService(house.houseId) });
  return { state: leaveTalk(state), replies: [serviceReply(items, (await ports.topic('emergency_phones'))?.text ?? null)] };
}

async function myService(ports: Ports, state: DialogState, resident: Resident, found: HouseRef[]): Promise<Outcome> {
  const known = state.draft?.house ?? resident.lastAddress;
  const houses = found.length > 0 ? found : known ? [known] : [];
  return houses.length > 0 ? showService(ports, state, houses) : askHouse(ports, state);
}

export async function talkButton(ports: Ports, state: DialogState, resident: Resident, action: string): Promise<Outcome | null> {
  if (action === 'talk:cancel') {
    const s = leaveTalk(state);
    return { state: s, replies: [state.step === 'rate_comment' ? TT.rateThanks : TT.notAdded(Boolean(s.draft))] };
  }
  if (action === 'jeu') return myService(ports, state, resident, []);
  if (action === 'jeu:other') return askHouse(ports, state);
  const m = /^(add|call|rate):(\d{1,9})(?::([1-5]))?$/.exec(action);
  if (!m) return null;
  const number = Number(m[2]);
  if (m[1] === 'call') return add(ports, state, number, { kind: 'call_request', text: '', photos: [] });
  if (m[1] === 'rate') return m[3] ? rate(ports, state, number, Number(m[3])) : null;
  if (state.held) return add(ports, state, number, { kind: 'message', ...state.held });
  const mine = (await ports.myRequests()).find((r) => r.number === number);
  // Закрытое отключением дополнить можно: там может оказаться и другая неисправность.
  if (mine && !mine.outage && openRequests([mine]).length === 0) return { state: enter(state, 'note', number, true), replies: [TT.requestClosed(number)] };
  return { state: enter(state, 'note', number), replies: [TT.askAddition(number)] };
}

async function rate(ports: Ports, state: DialogState, number: number, score: number): Promise<Outcome> {
  const r = await ports.rate(number, score);
  if (r === 'none') return { state, replies: [TT.requestUnknown] };
  if (r !== 'saved') return { state, replies: [r === 'already' ? TT.rateAlready : TT.rateEarly] };
  if (score > 3) return { state, replies: [TT.rateThanks] };
  return { state: enter(state, 'rate_comment', number), replies: [TT.rateWhy(number)] };
}

const LEAVE = new Set<Intent | null>(['cancel', 'menu', 'start']);
/** Эти слова и во время ожидания ответа значат то же, что всегда. */
const COMMANDS = new Set<Intent | null>(['start', 'menu', 'cancel', 'human', 'urgent', 'thanks', 'greeting']);
const ADD_WORDS = /^(?:хочу\s+|можно\s+)?(?:дополн|добав)\p{L}*(?:\s+к)?(?:\s+(?:моей|мою|свою|своей))?\s+заявк\p{L}*$/u;
const ADD_NUMBER = /(?:дополн|добав|уточн|забыл)\p{L}*.{0,30}?заявк\p{L}*\s+(?:номер\s+)?(\d{1,7})(?!\d)|^(?:к|по)\s+заявке\s+(?:номер\s+)?(\d{1,7})(?!\d)/u;
const MY_SERVICE = /(?:^|\s)(?:жэу|жеу|участ(?:ок|ка|ке))(?=\s|$)/u;
const MY_SERVICE_ASK = /(?:^|\s)(?:мое|моего|наше|нашего|какое|какой|телефон\p{L}*|номер\p{L}*|контакт\p{L}*|где|адрес|позвонить)(?=\s|$)|^(?:жэу|жеу)$/u;
const WHO_SERVES = /кто\s+(?:\p{L}+\s+){0,3}обслуживает|обслуживающ\p{L}+\s+организац/u;

function asksService(raw: string, n: string): boolean {
  if (namesDanger(raw)) return false;
  if (WHO_SERVES.test(n)) return !faultBeside(raw, 'jeu_contacts');
  return n.split(' ').length <= 9 && MY_SERVICE.test(n) && MY_SERVICE_ASK.test(n) && !looksLikeProblem(n);
}

async function stepText(ports: Ports, state: DialogState, raw: string, photos: string[]): Promise<Outcome | null> {
  if (state.talk?.closed) return toClosed(ports, state, { kind: 'message', text: raw, photos });
  const n = normalize(raw);
  const intent = intentOf(n);
  if (LEAVE.has(intent) && photos.length === 0) return talkCancel(state);
  if (state.step === 'jeu') {
    const p = await parse(ports, raw);
    if (p.houses.length > 0 && !looksLikeProblem(normalize(p.rest))) return showService(ports, state, p.houses);
    return intent || looksLikeProblem(n) || !/\d/u.test(n) ? null : { state, replies: [TT.serviceHouseUnknown], miss: true };
  }
  const number = state.talk!.number;
  if (state.step === 'note') return add(ports, state, number, { kind: 'message', text: raw, photos });
  if (!raw.trim()) return null;
  const danger = intent !== 'no' && (await ports.rateComment(number, raw));
  if (danger || namesDanger(raw)) return dangerAsNew(ports, state, number, { kind: 'message', text: raw, photos });
  return { state: leaveTalk(state), replies: [intent === 'no' ? TT.rateThanks : TT.rateSaved] };
}
function talkCancel(state: DialogState): Outcome {
  const s = leaveTalk(state);
  return { state: s, replies: [TT.notAdded(Boolean(s.draft))] };
}

/** Житель сам просит дополнить заявку: «к заявке 12 — код домофона 34», «дополнить заявку». */
async function asksToAdd(ports: Ports, state: DialogState, raw: string, n: string, photos: string[]): Promise<Outcome | null> {
  const m = ADD_NUMBER.exec(n);
  if (!m && !ADD_WORDS.test(n)) return null;
  const mine = await ports.myRequests();
  const open = openRequests(mine);
  if (m) {
    const number = Number(m[1] ?? m[2]);
    // О заявке, про которую бот сейчас спрашивает, ответ разберёт сам разговор: в нём может быть адрес.
    if (number === state.draft?.number || looksLikeQuestion(raw) || !mine.some((r) => r.number === number)) return null;
    const rest = n.replace(m[0], ' ').trim();
    if (rest || photos.length > 0) return add(ports, state, number, { kind: 'message', text: raw, photos });
    return talkButton(ports, state, { phone: null, lastAddress: null }, `add:${number}`);
  }
  if (open.length === 0) return { state, replies: [T.noRequests] };
  if (open.length === 1) return { state: enter(state, 'note', open[0]!.number), replies: [TT.askAddition(open[0]!.number)] };
  return { state, replies: [TT.pickRequest(open)] };
}

/** Ответ на вопрос сотрудника. Новая беда с адресом — это новая заявка, а не ответ; опасность в том же доме — та же заявка. */
async function answersStaff(ports: Ports, state: DialogState, raw: string, n: string, photos: string[]): Promise<Outcome | null> {
  if (!state.ask || state.draft || state.step !== 'idle') return null;
  if (COMMANDS.has(intentOf(n)) || n === 'справка' || n === 'мои заявки') return null;
  if (state.ask.outage && photos.length === 0 && looksLikeQuestion(raw) && !looksLikeProblem(n) && !detectHazard(n)) return null;
  const p = await parse(ports, raw);
  const a: RequestAddition = { kind: 'message', text: raw, photos };
  if (p.houses.length === 0) return add(ports, state, state.ask.number, a);
  const known = await ports.requestPlace(state.ask.number);
  // Заявка об опасности осталась без адреса (житель нажал «Отменить»), а теперь он его назвал.
  if (!known && p.houses.length === 1) return add(ports, state, state.ask.number, a, placeIn(p, photos));
  const same = p.houses.some((h) => h.houseId === known?.house.houseId);
  return looksLikeProblem(normalize(p.rest)) && !(same && namesDanger(raw)) ? null : add(ports, state, state.ask.number, a);
}

/** «Отмените заявку, уже сделали сами»: поданную отменяет диспетчер — слова уходят к нему в эту заявку. */
async function asksToCancel(ports: Ports, state: DialogState, raw: string, n: string, photos: string[]): Promise<Outcome | null> {
  const mine = await ports.myRequests();
  const to = cancelTarget(state, raw, n, mine, openRequests(mine));
  if (to === null) return null;
  if (to === 'drop') return { state: { ...state, step: 'idle', draft: null }, replies: [T.dropped] };
  return 'ask' in to ? askWhich(state, to.ask, raw, photos) : add(ports, state, to.number, { kind: 'message', text: raw, photos });
}

const placeIn = (p: Parsed, photos: string[]): Clarification => ({
  house: p.houses[0]!, photos, ...(p.flat ? { flat: p.flat } : {}), ...(p.phone ? { phone: p.phone } : {}), ...(p.rest ? { said: p.rest } : {}),
});

/** Ответ, если сообщение относится к разговору о заявке; иначе — состояние для обычного разбора. */
export async function talkText(ports: Ports, state: DialogState, resident: Resident, raw: string, photos: string[]): Promise<Outcome | DialogState> {
  if (TALK_STEPS.has(state.step)) {
    const out = await stepText(ports, state, raw, photos);
    if (out) return out;
  }
  if (state.step.startsWith('acc_')) return state;
  const n = normalize(raw);
  const s = leaveTalk(state);
  if (asksService(raw, n)) return myService(ports, s, resident, (await parse(ports, raw)).houses);
  const added = (await asksToCancel(ports, s, raw, n, photos)) ?? (await asksToAdd(ports, s, raw, n, photos));
  if (added) return added;
  const answer = await answersStaff(ports, s, raw, n, photos);
  // Ответа уже не ждут (заявку закрыли) — сообщение не теряем, разбираем как обычное.
  if (answer?.state.ask) return answer;
  const rest = answer?.state ?? s;
  const done = await afterDone(ports, rest, raw, n, photos);
  if (!done) return rest;
  return 'score' in done ? rate(ports, rest, done.number, done.score) : done;
}

/** Фото без понятных слов: спросить, к какой заявке, а если заявок в работе нет — начать новую. */
export async function photoOnly(ports: Ports, state: DialogState, resident: Resident, photos: string[], text: string): Promise<Outcome> {
  if (state.draft) return advance({ ...state, draft: withPhotos(state, photos) }, resident, [TT.photoTaken]);
  const open = openRequests(await ports.myRequests());
  if (open.length > 0) return { state: { ...state, held: { text, photos } }, replies: [TT.photoTo(open)] };
  return advance({ ...state, draft: withPhotos(state, photos) }, resident, [TT.photoTaken]);
}

export function withPhotos(state: DialogState, photos: string[]) {
  const d = state.draft ?? emptyDraft();
  return { ...d, photos: [...new Set([...(d.photos ?? []), ...photos])].slice(0, PHOTO_LIMIT) };
}
