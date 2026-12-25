// Текст жителя (уже склеенный из сообщений, написанных подряд). Справка — раньше заявки, если это вопрос.
import { parse, type Parsed } from './absorb.ts';
import { bareFlat, COMMON_PLACE } from './address.ts';
import { onAccountButton, onAccountText } from './account-engine.ts';
import { referenceList } from './engine-buttons.ts';
import { hintHazard, hintIntent, hintKind, hintReference, hintRefines, hintSaysProblem, hintSaysQuestion } from './engine-hint.ts';
import { faultBeside } from './fault-beside.ts';
import { raiseElsewhere } from './alarm.ts';
import { advance } from './flow.ts';
import { hintsTrouble } from '../../hazard/index.ts';
import { alarmed, dangerWith } from './hazard.ts';
import { intentOf, type Intent } from './intent.ts';
import { looksLikeProblem, problemKind, type ProblemKind } from './problem.ts';
import { humanReply, openRequests } from './talk-replies.ts';
import { menu, myRequests, otherCityReply, reply, T, topicButtons } from './replies.ts';
import { looksLikeQuestion, normalize } from './text.ts';
import { emptyDraft, type DialogState, type Draft, type Hint, type Outcome, type Ports, type Resident } from './types.ts';

/** Шаги, где ждём ответ кнопкой. */
const BUTTON_STEPS = new Set<DialogState['step']>(['hazard', 'house_choice', 'confirm']);

/** Темы справки, которые важнее заявки даже без вопроса: этим занимаются другие организации или абонентский отдел. */
const REFERENCE_FIRST = new Set(['intercom', 'garbage', 'billing', 'recalculation', 'meter_readings', 'documents', 'capremont']);

/** Темы про отключения: справка не знает адреса, поэтому жалоба рядом с вопросом — всегда заявка (владелец, 23.12.2026). */
const OUTAGE_TOPICS = new Set(['water_outage', 'heating_season']);
const RESOURCE_KINDS = new Set<ProblemKind | null>(['no_water', 'no_hot_water', 'no_heating', 'weak_heating', 'no_electricity']);
const ASKS_WHEN = /(?:когда|до\s+скольки|скоро\s+ли).{0,40}(?:дадут|включ|подключ|появ|будет|верн|восстанов)|как\s+долго|надолго/u;

/** Первый вопрос заявки с пояснением перед ним в том же сообщении. */
function introduce(out: Outcome, intro: string): Outcome {
  const ask = out.replies.at(-1)!;
  return { ...out, replies: [...out.replies.slice(0, -1), { ...ask, text: `${intro}\n\n${ask.text}` }] };
}

async function emergencyText(ports: Ports): Promise<string> {
  return (await ports.topic('emergency_phones'))?.text ?? T.urgent;
}

async function onIntent(ports: Ports, state: DialogState, resident: Resident, intent: Intent): Promise<Outcome | null> {
  const draft = Boolean(state.draft);
  if (intent === 'start' || intent === 'menu') return { state, replies: [menu(draft, resident.accounts)] };
  if (intent === 'greeting' && !draft) return { state, replies: [{ ...menu(false, resident.accounts), text: `${T.greeting} ${menu(false).text}` }] };
  if (intent === 'thanks' && !draft) return { state, replies: [T.thanks] };
  if (intent === 'status') return { state, replies: [myRequests(await ports.myRequests())] };
  if (intent === 'cancel') return { state: { ...state, step: 'idle', draft: null }, replies: [draft ? T.dropped : T.nothingToCancel] };
  if (intent === 'human') return { state, replies: [humanReply(await emergencyText(ports), openRequests(await ports.myRequests()))] };
  // Заявка об опасности уже у диспетчера: «срочно!» уйдёт в неё.
  if (intent === 'urgent' && state.draft?.number === undefined) {
    const s = { ...state, step: 'problem' as const, draft: state.draft ?? emptyDraft() };
    return { state: s, replies: [reply(`${await emergencyText(ports)}\n\n${T.urgent}`)] };
  }
  return null;
}

/** Ответ на вопрос шага: да/нет/не знаю про опасность, номер квартиры, «без телефона». */
function stepAnswer(state: DialogState, intent: Intent | null, raw: string): Draft | null {
  const d = state.draft;
  if (!d) return null;
  if (state.step === 'hazard' && (intent === 'yes' || intent === 'no' || intent === 'dont_know')) {
    return { ...d, hazard: intent === 'dont_know' ? 'unknown' : intent };
  }
  if (state.step === 'flat') {
    const flat = bareFlat(raw);
    if (flat) return { ...d, flat };
    if (COMMON_PLACE.test(normalize(raw))) return { ...d, common: true };
  }
  if (state.step === 'phone' && (intent === 'no' || /без телефона|не хочу|не дам|не буду/u.test(normalize(raw)))) return { ...d, noPhone: true };
  return null;
}

/** Слова, которые ничего не сообщают диспетчеру. «Срочно» и «не знаю» по заявке об опасности — сообщают. */
const EMPTY_WORDS = new Set<Intent | null>(['start', 'menu', 'greeting', 'thanks', 'status', 'cancel', 'human', 'yes', 'no']);

/**
 * Подробность ли это. На шаге «что случилось» и рядом с вопросом об отключении подходит любой текст; на других шагах — только похожий
 * на неисправность (не адрес с опечаткой). Заявка об опасности уже у диспетчера — ему видно всё сказанное, и адрес с опечаткой тоже.
 */
function isDetail(d: Draft, said: string, step: DialogState['step'], hint: Hint | null): boolean {
  const rest = normalize(said);
  const words = rest.split(' ').filter(Boolean).length;
  const intent = intentOf(rest);
  if (d.number !== undefined) return words >= 1 && !EMPTY_WORDS.has(intent);
  if (intent !== null && !faultBeside(said, null)) return false;
  if (step === 'problem' || step === 'idle' || step === 'outage_scale') return words >= 1;
  return looksLikeProblem(rest) || words >= 5 || (hintSaysProblem(hint) && words >= 2);
}

/** Внести разобранное в черновик. Описание дописывается, если житель добавил подробности. */
function merge(d: Draft, p: Parsed, step: DialogState['step'], hint: Hint | null = null): Draft {
  const out: Draft = { ...d };
  if (p.houses.length === 1) Object.assign(out, { house: p.houses[0]!, options: [] });
  else if (p.houses.length > 1) Object.assign(out, { house: null, options: p.houses });
  if (p.flat) out.flat = p.flat;
  if (p.phone) out.phone = p.phone;
  // Правила опасности не увидели, а помощник (ИИ) увидел: он может поднять тревогу сам. Снять её — нет.
  const byAi = !dangerWith(d, p.rest) && hintHazard(hint);
  const danger = byAi || dangerWith(d, p.rest);
  if (danger || isDetail(d, p.rest, step, hint)) out.problem = out.problem ? `${out.problem}. ${p.rest}` : p.rest;
  // «Нет» сказано о прежних словах: дописал новое тревожное — спросим ещё раз.
  if (out.hazard === 'no' && out.problem !== d.problem && hintsTrouble(p.rest)) out.hazard = null;
  // Опасность уже названа — спрашивать о ней незачем.
  if (danger) Object.assign(out, { hazard: 'yes' }, byAi ? { aiHazard: true } : {});
  if (out.problem) {
    // Правила главнее; помощник — только если правила вид не определили или если он уверенно уточняет вид правил.
    const byRules = problemKind(out.problem);
    const refined = byRules ? hintRefines(byRules, hint) : null;
    const guessed = byRules ? null : hintKind(hint);
    if (refined) Object.assign(out, { kind: refined, kindByAi: true });
    else if (byRules || guessed) Object.assign(out, { kind: byRules ?? guessed, kindByAi: !byRules });
    else if (!d.kindByAi) Object.assign(out, { kind: null, kindByAi: false });
  }
  return out;
}

async function withoutDraft(ports: Ports, state: DialogState, resident: Resident, raw: string, p: Parsed, hint: Hint | null): Promise<Outcome> {
  const said = p.rest || raw;
  const n = normalize(said);
  const aiRef = hintReference(hint);
  const ref = (await ports.reference(normalize(raw))) ?? (aiRef ? await referenceByCode(ports, aiRef) : null);
  // Помощник уверенно видит вопрос, а правила — лишь слова-приметы без вида неисправности: это вопрос, не заявка.
  const aiQuestion = hintSaysQuestion(hint) && problemKind(said) === null;
  const problem = (looksLikeProblem(said) && !aiQuestion) || hintSaysProblem(hint);
  const asked = looksLikeQuestion(raw) || aiQuestion;
  const outage = ref !== null && OUTAGE_TOPICS.has(ref.code);
  const danger = dangerWith(null, raw) || hintHazard(hint);
  if (ref && (asked || !problem || outage || REFERENCE_FIRST.has(ref.code))) {
    const fault = danger || faultBeside(p.rest || raw, ref.code, hint) || (outage && problem && !asked);
    if (!fault) return { state, replies: [reply(ref.answer.text, ...topicButtons(ref.answer.buttons))] };
    // И вопрос, и неисправность: ответ справки и сразу заявка. Кнопок у ответа нет — бот ждёт следующий шаг заявки.
    const out = advance({ ...state, draft: merge(emptyDraft(), p, 'problem', hint) }, resident, [reply(ref.answer.text)]);
    return danger ? out : introduce(out, T.faultToo);
  }
  if (danger || problem || p.houses.length > 0) {
    const draft = merge(emptyDraft(), p, 'problem', hint);
    const out = advance({ ...state, draft }, resident);
    return !danger && ASKS_WHEN.test(n) && RESOURCE_KINDS.has(draft.kind) ? introduce(out, draft.house ? T.noTerm : T.termByAddress) : out;
  }
  if (asked) {
    const fallback = await ports.topic('fallback');
    return { state, replies: [fallback ? reply(fallback.text, ...topicButtons(fallback.buttons)) : T.noAnswer] };
  }
  return { state, replies: [T.notUnderstood] };
}

async function referenceByCode(ports: Ports, code: string) {
  const answer = await ports.topic(code);
  return answer ? { code, answer } : null;
}

/** Житель сам спрашивает про свой счёт (только при включённой галочке). */
const MY_ACCOUNT = /^(мой |моя |мои )?(лицевой сч[её]т|долг|квитанци[яи]|задолженность)$|^сколько (я )?(должен|должна|к оплате)/u;

/** Шаги проверки счёта и «мой долг» — раньше заявки и помощника. */
async function accountText(ports: Ports, state: DialogState, resident: Resident, raw: string, n: string): Promise<Outcome | null> {
  if (!resident.accounts) return null;
  if (state.step.startsWith('acc_')) {
    const intent = intentOf(n);
    if (intent === 'menu' || intent === 'start' || intent === 'cancel') return { state: { ...state, step: 'idle', acc: undefined, rd: undefined }, replies: [menu(Boolean(state.draft), true)] };
    return onAccountText(ports, state, raw, Boolean(resident.readings));
  }
  return MY_ACCOUNT.test(n) ? onAccountButton(ports, state, resident, 'acc') : null;
}

/** «Батарея течёт, когда придёт мастер?», «прорвало трубу, позовите диспетчера»: заявок в работе нет — это новая неисправность. */
async function faultFirst(ports: Ports, state: DialogState, intent: Intent, raw: string): Promise<boolean> {
  if (state.draft || (intent !== 'status' && intent !== 'human') || !faultBeside(raw, null)) return false;
  return openRequests(await ports.myRequests()).length === 0;
}

/**
 * Опасность: её увидели правила, и заявка уйдёт сейчас же (alarm.ts). Ни помощник (ИИ), ни справка, ни вопрос бота её не отменяют.
 * hint — правила её не увидели, а помощник увидел: тогда тревогу поднимает он, порядок тот же.
 * В черновике другой дом — у опасности своя заявка: иначе адрес прежней жалобы потерялся бы.
 */
async function onDanger(ports: Ports, state: DialogState, resident: Resident, raw: string, photos: string[], hint: Hint | null): Promise<Outcome> {
  const s = state.step.startsWith('acc_') ? { ...state, step: 'idle' as const, acc: undefined, rd: undefined } : state;
  const read = await parse(ports, raw);
  // Адрес вычитается из слов — признак опасности при этом потеряться не должен.
  const p = (hint ? read.rest : dangerWith(s.draft, read.rest)) ? read : { ...read, rest: raw };
  if (!s.draft) return withoutDraft(ports, s, resident, raw, p, hint);
  const here = s.draft.house?.houseId;
  if (here && p.houses.length > 0 && !p.houses.some((h) => h.houseId === here)) return raiseElsewhere(ports, s, resident, p, photos, hint !== null);
  return advance({ ...s, draft: { ...merge(s.draft, p, s.step, hint), hazard: 'yes' } }, resident);
}

/** Заявка об опасности уже у диспетчера: ответ на вопрос бота или просто слова — и то и другое уйдёт в неё (alarm.ts, follow). */
function onRaised(state: DialogState, resident: Resident, given: Parsed): Outcome {
  // Другой город — не наш дом, даже если улица похожа: слова увидит диспетчер.
  const p = given.otherCity ? { ...given, houses: [] } : given;
  const draft = merge(state.draft!, p, state.step);
  if (state.step === 'flat' && !draft.flat && draft.problem !== state.draft!.problem) draft.noFlat = true;
  return advance({ ...state, draft }, resident);
}

export async function onText(
  ports: Ports, state: DialogState, resident: Resident, raw: string, hint: Hint | null = null, photos: string[] = [],
): Promise<Outcome> {
  if (dangerWith(state.draft, raw)) return onDanger(ports, state, resident, raw, photos, null);
  if (hintHazard(hint) && !(state.draft && alarmed(state.draft))) return onDanger(ports, state, resident, raw, photos, hint);
  const n = normalize(raw);
  const acc = await accountText(ports, state, resident, raw, n);
  if (acc) return acc;
  const answered = stepAnswer(state, intentOf(n), raw);
  if (answered) return advance({ ...state, draft: answered }, resident);
  // Короткие намерения — по правилам; помощник — только если правила не узнали и это не жалоба по правилам.
  const intent = intentOf(n) ?? (looksLikeProblem(n) ? null : hintIntent(hint));
  if (intent && intent !== 'yes' && intent !== 'no' && intent !== 'dont_know' && !(await faultFirst(ports, state, intent, raw))) {
    const out = await onIntent(ports, state, resident, intent);
    if (out) return out;
  }
  if (n === 'справка') return referenceList(ports, state);
  const p = await parse(ports, raw);
  if (state.draft?.number !== undefined) return onRaised(state, resident, p);
  if (p.otherCity) return { state, replies: [otherCityReply(p.otherCity)] };
  if (!state.draft) return withoutDraft(ports, state, resident, raw, p, hint);
  const draft = merge(state.draft, p, state.step, hint);
  const noHouse = (state.step === 'address' || state.step === 'house_choice') && !draft.house && draft.options.length === 0;
  if (noHouse && draft.problem === state.draft.problem) return { state, replies: [T.houseNotFound] };
  const out = advance({ ...state, draft }, resident);
  // Тот же вопрос второй раз подряд: объяснить почему, а не повторять молча («Есть ли опасность?» дважды).
  // Если житель дописал подробности или адрес — это не непонятый ответ, вопрос просто повторяется после карточки.
  const same = (d: Draft) => JSON.stringify({ ...d, phone: null });
  if (out.state.step === state.step && BUTTON_STEPS.has(state.step) && same(draft) === same(state.draft)) {
    const phoneTaken = Boolean(p.phone) && p.phone !== state.draft.phone;
    out.replies.unshift(phoneTaken ? T.phoneSaved : T.useButtons);
  }
  return out;
}
