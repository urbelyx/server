// Тревога сразу (решение владельца 24.12.2026): житель назвал опасность — заявка уходит диспетчеру в ту же минуту, без адреса, телефона,
// кнопки «Отправить» и помощника (ИИ). Дальше бот только уточняет, и всё уточнённое попадает в эту же заявку. Снимает тревогу человек.
// Опасность, которую правила не увидели, а помощник (ИИ) увидел, поднимается так же — с пометкой, чья это догадка.
import type { Parsed } from './absorb.ts';
import { advance } from './flow.ts';
import { alarmed, dangerNow, namesDanger } from './hazard.ts';
import { problemKind } from './problem.ts';
import { ANSWERED } from './clarify.ts';
import { addressLine, B, reply, T } from './replies.ts';
import { dangerAsNew, leaveTalk, nextHour } from './talk.ts';
import { TT } from './talk-replies.ts';
import { emptyDraft, type AddResult, type Clarification, type DialogState, type Draft, type Input, type Outcome, type Ports, type Reply, type Resident } from './types.ts';

/** Памятку по этим словам житель получил, как только их прислал (process.ts, warn). «Да» на вопрос об опасности своей памятки не имеет. */
function advised(d: Draft): boolean {
  const kind = dangerNow(d.problem ?? '');
  return kind !== null && kind !== 'reported';
}

const withText = (r: Reply, before: string): Reply => (before ? { ...r, text: `${before}\n\n${r.text}` } : r);

/** Следующий вопрос по заявке, которая уже у диспетчера. Спрашивать больше нечего — разговор закончен: проверять и отправлять нечего. */
function next(out: Outcome, resident: Resident, told: string, head: Reply[], justNow = false): Outcome {
  const { state, replies } = advance(out.state, { ...resident, ...out.resident });
  const d = state.draft!;
  const known: Partial<Resident> = {
    ...out.resident, ...(d.house ? { lastAddress: { houseId: d.house.houseId, text: d.house.text } } : {}), ...(d.phone ? { phone: d.phone } : {}),
  };
  if (state.step !== 'confirm') return { state, replies: [...head, withText(replies.at(-1)!, told)], resident: known };
  const ready = TT.alarmReady(justNow ? null : d.number!, addressLine(d), d.phone);
  return { state: { ...state, step: 'idle', draft: null, ask: nextHour(d.number!) }, replies: [...head, withText(ready, told)], resident: known };
}

/** Опасность названа, а заявки ещё нет — завести её сейчас с тем, что известно. Последний ответ (вопрос) заменяется своим. */
export async function raise(ports: Ports, before: DialogState, out: Outcome, resident: Resident): Promise<Outcome> {
  const d = out.state.draft;
  if (!d || d.hazard !== 'yes' || d.number !== undefined) return out;
  // Фото, про которое бот спросил «к какой заявке»: ответили опасностью — оно о ней.
  const { held } = before;
  const draft: Draft = {
    ...d, problem: held?.text ? [held.text, d.problem].filter(Boolean).join('. ') : d.problem,
    phone: d.phone ?? out.resident?.phone ?? resident.phone, photos: [...new Set([...(held?.photos ?? []), ...(d.photos ?? [])])],
  };
  const seq = out.state.seq + 1;
  const { number } = await ports.submit(draft, seq);
  const raised: Draft = { ...draft, photos: [], number, raisedAt: new Date().toISOString() };
  const state = { ...out.state, seq, held: undefined, draft: raised };
  return next({ ...out, state }, resident, d.aiHazard ? TT.alarmByAi(number) : TT.alarmRaised(number, advised(d)), out.replies.slice(0, -1), true);
}

/**
 * Разговор разобрать не вышло (сбой): слова об опасности уходят диспетчеру как есть, новой заявкой, без поиска адреса и темы в них.
 * Прежний черновик при этом пропадает — разговор продолжается с вопроса об адресе.
 */
export async function raisePlain(ports: Ports, seq: number, resident: Resident, text: string, photos: string[]): Promise<Outcome> {
  const d: Draft = { ...emptyDraft(), problem: text, hazard: 'yes', phone: resident.phone, photos };
  const { number } = await ports.submit(d, seq);
  const draft: Draft = { ...d, photos: [], number, raisedAt: new Date().toISOString() };
  return { state: { step: 'address', seq, draft }, replies: [reply(`${TT.alarmRaised(number, advised(d))}\n\n${T.askDangerPlace}`)] };
}

/** Опасность в другом доме — своя заявка и своя тревога. Черновик и его вопрос остаются как были. aiHazard — увидел её помощник (ИИ). */
export async function raiseElsewhere(ports: Ports, state: DialogState, resident: Resident, p: Parsed, photos: string[], aiHazard = false): Promise<Outcome> {
  const current = state.draft!;
  const house = p.houses.length === 1 ? p.houses[0]! : null;
  const d: Draft = {
    ...emptyDraft(), problem: p.rest, kind: problemKind(p.rest), hazard: 'yes', house, options: house ? [] : p.houses,
    flat: p.flat, phone: p.phone ?? current.phone ?? resident.phone, photos, ...(aiHazard ? { aiHazard } : {}),
  };
  const seq = state.seq + 1;
  const { number } = await ports.submit(d, seq);
  const draft = { ...current, photos: (current.photos ?? []).filter((id) => !photos.includes(id)) };
  return advance({ ...state, seq, draft }, resident, [TT.alarmElsewhere(number, house?.text ?? null, advised(d))]);
}

/** Чем черновик после сообщения отличается от прежнего. Стёртое («Изменить адрес») не в счёт: в заявке остаётся последнее известное. */
function changes(was: Draft, now: Draft): Clarification {
  const c: Clarification = {};
  if (now.house && now.house.houseId !== was.house?.houseId) c.house = now.house;
  if (!now.house && now.options.length > 1 && now.options !== was.options) c.options = now.options.map((h) => h.text);
  if (now.flat && now.flat !== was.flat) c.flat = now.flat;
  if (now.common && !was.common) c.common = true;
  if (now.phone && now.phone !== was.phone) c.phone = now.phone;
  const said = now.problem && now.problem !== was.problem ? now.problem.slice(was.problem?.length ?? 0).replace(/^\.\s+/u, '') : '';
  if (said) c.said = said;
  if (now.photos?.length) c.photos = now.photos;
  if (now.hazard && now.hazard !== was.hazard) Object.assign(c, { hazard: now.hazard }, now.hazard === 'yes' && now.aiHazard ? { byAi: true } : {});
  return c;
}

/** Заявку тем временем закрыли: слова об опасности — новая тревога, остальное разбирается как обычное сообщение. */
async function over(ports: Ports, before: DialogState, input: Input, c: Clarification, r: AddResult, again: (s: DialogState) => Promise<Outcome>): Promise<Outcome> {
  const number = before.draft!.number!;
  const state: DialogState = { ...leaveTalk(before), step: 'idle', draft: null, ask: undefined };
  const yes = c.hazard === 'yes' && !(input.kind === 'text' && namesDanger(input.text));
  if (yes) return dangerAsNew(ports, state, number, { kind: 'message', text: c.said ?? ANSWERED.yes, photos: c.photos ?? [] });
  if (input.kind !== 'text') return { state, replies: [TT.requestClosed(number)] };
  if (r !== 'danger' && !namesDanger(input.text)) return again(state);
  return dangerAsNew(ports, state, number, { kind: 'message', text: input.text, photos: input.photos ?? [] });
}

/** Что сказать о переданном. Опасность по заявке названа только сейчас — тревога поднята этим сообщением. */
function passed(d: Draft, c: Clarification): string {
  if (c.hazard === 'yes') return c.byAi ? TT.alarmByAi(d.number!) : TT.alarmRaised(d.number!, advised({ ...d, problem: c.said ?? null }));
  return c.said || c.hazard ? TT.alarmPassed : '';
}

/**
 * Заявка об опасности уже у диспетчера: всё, что житель добавил этим сообщением, — туда же. «Отмена» останавливает только вопросы бота.
 * again — разобрать сообщение заново, без этой заявки.
 */
export async function follow(
  ports: Ports, before: DialogState, input: Input, out: Outcome, resident: Resident, again: (s: DialogState) => Promise<Outcome>,
): Promise<Outcome> {
  const was = before.draft;
  if (was?.number === undefined) return out;
  const now = out.state.draft;
  const c = now ? changes(was, now) : { said: input.kind === 'text' ? input.text : B.drop.text };
  if (was.silent) c.back = true;
  // Ответ ничего не добавил («без телефона», «Продолжить»): если спрашивать больше нечего, разговор закончен, а не «Проверьте заявку».
  if (!Object.keys(c).length) return out.state.step === 'confirm' ? next(out, resident, '', []) : out;
  const r = await ports.clarify(was.number, c);
  if (r === 'closed' || r === 'danger' || r === 'none') return over(ports, before, input, c, r, again);
  if (!now) return { ...out, state: { ...out.state, ask: nextHour(was.number) }, replies: [alarmed(was) ? TT.alarmStays(was.number) : TT.requestStays(was.number)] };
  // Адрес мог тем временем указать диспетчер — тогда спрашивать его незачем.
  const place = now.house ? null : await ports.requestPlace(was.number);
  const draft: Draft = { ...now, photos: [], silent: undefined, ...(place ? { house: place.house, options: [], flat: now.flat ?? place.flat } : {}) };
  const told = next({ ...out, state: { ...out.state, draft } }, resident, passed(draft, c), out.replies.filter((x) => x === TT.photoTaken));
  if (!c.said || before.step !== 'address' || told.state.step !== 'address') return told;
  return { ...told, replies: [...told.replies.slice(0, -1), { ...told.replies.at(-1)!, text: TT.alarmNoHouse }] };
}

/** «Да» под старым вопросом, когда разговор уже закончен: заявка у диспетчера, тревога поднимается по ней. */
export async function lateYes(ports: Ports, state: DialogState): Promise<Outcome | null> {
  const number = state.draft ? undefined : state.ask?.number;
  if (number === undefined) return null;
  const said = { kind: 'message' as const, text: ANSWERED.yes, photos: [] };
  const r = await ports.addToRequest(number, { ...said, danger: 'resident' });
  if (r === 'danger') return dangerAsNew(ports, state, number, said);
  return r === 'none' ? null : { state: { ...state, ask: nextHour(number) }, replies: [reply(TT.alarmRaised(number, false), [B.my], [B.menu])] };
}

/** Пока заявка об опасности у диспетчера, «Отменить» не предлагаем: тревогу этим не снять. */
export function withoutDrop(out: Outcome): Outcome {
  if (out.state.draft?.number === undefined) return out;
  const replies = out.replies.map((r) => ({ ...r, buttons: r.buttons.map((row) => row.filter((b) => b.action !== 'drop')).filter((row) => row.length > 0) }));
  return { ...out, replies };
}
