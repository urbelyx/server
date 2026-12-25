// Нажатия кнопок и контакт. Кнопки отвечают сразу, без паузы на дописывание.
import { onAccountButton, onAccountContact } from './account-engine.ts';
import { advance } from './flow.ts';
import { alarmed } from './hazard.ts';
import { closedText, contactsInstead, isUrgent } from './hours.ts';
import { B, contactsReply, menu, myRequests, reply, submitted, T, topicButtons } from './replies.ts';
import { emptyDraft, type DialogState, type Draft, type HazardAnswer, type Outcome, type Ports, type Resident } from './types.ts';

const HAZARD: Record<string, HazardAnswer> = { 'hz:yes': 'yes', 'hz:no': 'no', 'hz:unknown': 'unknown' };

export async function referenceList(ports: Ports, state: DialogState): Promise<Outcome> {
  const topics = await ports.topics();
  if (topics.length === 0) return { state, replies: [T.noTopics] };
  const rows = topics.slice(0, 12).map((t) => [{ text: t.title.slice(0, 64), kind: 'action' as const, action: `ref:${t.code}` }]);
  return { state, replies: [reply('Выберите тему:', ...rows, [B.menu])] };
}

async function topicReply(ports: Ports, state: DialogState, code: string): Promise<Outcome> {
  const a = await ports.topic(code);
  return { state, replies: [a ? reply(a.text, ...topicButtons(a.buttons)) : T.noAnswer] };
}

/** Записать обращение. Дом чужой, и контакты даны — так и сказать, заявка уже закрыта с этим результатом. */
async function submitDraft(ports: Ports, state: DialogState, d: Draft): Promise<Outcome> {
  const { number, contacts } = await ports.submit(d, state.seq + 1);
  const lastAddress = d.house ? { houseId: d.house.houseId, text: d.house.text } : null;
  const resident: Partial<Resident> = { lastAddress, ...(d.phone ? { phone: d.phone } : {}) };
  const said = contacts ? contactsReply(number, contacts) : submitted(number);
  return { state: { step: 'idle', draft: null, seq: state.seq + 1 }, replies: [said], resident };
}

/** Чужой дом с проверенными контактами: «Отправить» не ждём — сразу записываем и отвечаем. */
export async function settlePartner(ports: Ports, out: Outcome): Promise<Outcome> {
  const d = out.state.draft;
  if (out.state.step !== 'confirm' || !d || !contactsInstead(d)) return out;
  const done = await submitDraft(ports, out.state, d);
  // Карточка проверки больше не нужна: вместо неё ответ с контактами, остальное (например, «фото получил») остаётся.
  return { ...done, replies: [...out.replies.slice(0, -1), ...done.replies], resident: { ...out.resident, ...done.resident } };
}

async function send(ports: Ports, state: DialogState): Promise<Outcome> {
  const d = state.draft;
  // Заявка об опасности уже у диспетчера: «Отправить» под старым сообщением второй не заводит.
  if (!d || state.step !== 'confirm' || d.number !== undefined) return { state, replies: [menu(Boolean(d))] };
  // Черновик остаётся на шаге проверки: когда приём откроется, житель нажмёт «Отправить» ещё раз.
  const closed = isUrgent(d) ? null : await closedText(ports);
  if (closed) return { state, replies: [reply(`${closed}\n\nЗаявку я сохранил. Когда приём откроется, нажмите «Отправить».`, [B.send], [B.menu])] };
  return submitDraft(ports, state, d);
}

function chooseHouse(state: DialogState, resident: Resident, id: string): Outcome {
  const d = state.draft ?? emptyDraft();
  const house = id === 'last' ? resident.lastAddress : (d.options.find((h) => h.houseId === id) ?? null);
  if (!house) return advance({ ...state, draft: d }, resident);
  return advance({ ...state, draft: { ...d, house, options: [] } }, resident);
}

/** Кнопки черновика: адрес, общее место, без телефона, опасность, изменить адрес. */
function draftButton(state: DialogState, resident: Resident, action: string): Outcome | null {
  const d = state.draft;
  if (action.startsWith('addr:')) return chooseHouse(state, resident, action.slice(5));
  if (!d) return null;
  if (action === 'resume') return advance(state, resident);
  if (action === 'common') return advance({ ...state, draft: { ...d, common: true } }, resident);
  if (action === 'nophone') return advance({ ...state, draft: { ...d, noPhone: true } }, resident);
  // Старая кнопка «Нет» под прежним вопросом поднятую тревогу не отменяет.
  if (action in HAZARD) return advance(!alarmed(d) ? { ...state, draft: { ...d, hazard: HAZARD[action]! } } : state, resident);
  if (action === 'edit_address') return advance({ ...state, draft: { ...d, house: null, options: [], flat: null, common: false } }, resident);
  return null;
}

export async function onButton(ports: Ports, state: DialogState, resident: Resident, action: string): Promise<Outcome> {
  if (action === 'menu') return { state: { ...state, step: state.step.startsWith('acc_') ? 'idle' : state.step }, replies: [menu(Boolean(state.draft), resident.accounts)] };
  if (action === 'acc' || action.startsWith('acc:')) return onAccountButton(ports, state, resident, action);
  if (action === 'new') return advance({ ...state, draft: state.draft ?? emptyDraft() }, resident);
  if (action === 'my') return { state, replies: [myRequests(await ports.myRequests())] };
  if (action === 'ref') return referenceList(ports, state);
  if (action.startsWith('ref:')) return topicReply(ports, state, action.slice(4));
  if (action === 'send') return send(ports, state);
  if (action === 'drop') return { state: { ...state, step: 'idle', draft: null }, replies: [state.draft ? T.dropped : menu(false)] };
  return draftButton(state, resident, action) ?? { state, replies: [menu(Boolean(state.draft))] };
}

export function onContact(state: DialogState, resident: Resident, phone: string, verified = false): Outcome {
  if (state.step === 'acc_phone' && resident.accounts) return { ...onAccountContact(state, verified), resident: { phone } };
  if (!state.draft) return { state, replies: [reply('Спасибо, номер сохранён.', [B.menu])], resident: { phone } };
  const out = advance({ ...state, draft: { ...state.draft, phone } }, { ...resident, phone });
  return { ...out, resident: { phone } };
}
