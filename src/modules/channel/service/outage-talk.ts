// По адресу жителя действует подтверждённое отключение (решение владельца 23.12): назвать причину и срок, спросить масштаб.
// Весь дом — обращение сохраняется и связывается, ремонтной заявки нет. Только у него — обычная заявка. Срок прошёл — диспетчеру.
import { detectHazard } from '../../hazard/index.ts';
import { ownFault, saysWholeHouse } from '../../outages/index.ts';
import { advance, suspicious } from './flow.ts';
import { dangerWith } from './hazard.ts';
import { B, btn, reply } from './replies.ts';
import { afterOutage } from './talk.ts';
import { normalize } from './text.ts';
import type { DialogState, Draft, Input, OutageAnswer, OutageInfo, Outcome, Ports, Reply, Resident } from './types.ts';

const WHAT: Record<OutageInfo['resource'], string> = {
  cold_water: 'холодной воды', hot_water: 'горячей воды', heating: 'отопления', electricity: 'электричества', gas: 'газа',
};
const BACK: Record<OutageInfo['resource'], string> = {
  cold_water: 'воды', hot_water: 'горячей воды', heating: 'отопления', electricity: 'света', gas: 'газа',
};

/** Время жителя: организация работает по Екатеринбургу (UTC+5). */
const when = (d: Date) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Yekaterinburg', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(d);

function told(o: OutageInfo): string {
  const kind = o.planned ? 'плановое отключение' : 'аварийное отключение';
  const until = o.until ? `Обещают восстановить: ${when(o.until)}.` : 'Срок восстановления пока не сообщили.';
  return `${o.part ? 'В части вашего дома' : 'По вашему адресу'} сейчас ${kind} ${WHAT[o.resource]}. Причина: ${o.reason.replace(/[.\s]+$/u, '')}. ${until}`;
}

const askScale = (o: OutageInfo): Reply => reply(`${told(o)}\n\nТак во всём доме или только у вас?`,
  [btn('Во всём доме', 'out:house'), btn('Только у меня', 'out:own')], [btn('В подъезде или по стояку', 'out:part')], [btn('Не знаю', 'out:unknown')]);

const saved = (n: number, o: OutageInfo): Reply => reply(
  `Обращение №${n} сохранил и связал с этим отключением. Мастера вызывать не нужно. Если после восстановления ${BACK[o.resource]} у вас не будет, напишите сюда.`, [B.my], [B.menu]);

const TO_PERSON = reply('Оформлю заявку, чтобы её посмотрел диспетчер.');

const OVERDUE = (o: OutageInfo): Reply => reply(
  `По вашему адресу было отключение ${WHAT[o.resource]}, срок восстановления уже прошёл. Передам обращение диспетчеру, чтобы он проверил.`);

/** Опасность и своя поломка — обычный порядок, даже если ресурс в доме отключён. */
export function plainFault(d: Draft): boolean {
  return d.hazard === 'yes' || Boolean(d.aiHazard) || ownFault(d.problem) || detectHazard(d.problem ?? '') !== null;
}

const BUTTON: Record<string, OutageAnswer> = { 'out:house': 'house', 'out:unknown': 'house', 'out:own': 'own', 'out:part': 'part' };

const OWN = /^(?:только )?(?:у меня|у нас|в квартире)$/u;
const PART = /^(?:только )?(?:в (?:нашем )?подъезде|по стояку|стояк|подъезд)$/u;
const UNSURE = /^(?:да )?(?:не знаю|незнаю|хз)$/u;
const WHOLE = /^(?:во )?вс(?:ем|его) дом\p{L}*$/u;

/** Что житель сказал сверх самого ответа о масштабе: эти слова остаются в обращении. */
export function besideAnswer(input: Input): string | null {
  if (input.kind !== 'text') return null;
  const n = normalize(input.text);
  return UNSURE.test(n) || WHOLE.test(n) || OWN.test(n) || PART.test(n) ? null : input.text.trim();
}

/** Ответ на вопрос о масштабе: кнопкой или словами. */
export function scaleAnswer(state: DialogState, input: Input): OutageAnswer | null {
  if (state.step !== 'outage_scale' || !state.draft?.outage) return null;
  if (input.kind === 'button') return BUTTON[input.action] ?? null;
  if (input.kind !== 'text' || input.photos?.length) return null;
  const n = normalize(input.text);
  // Вместе с ответом назвал опасность или свою поломку: это обычная заявка, а не обращение об отключении.
  if (dangerWith(state.draft, input.text) || (saysWholeHouse(input.text) && ownFault(input.text))) return null;
  if (UNSURE.test(n) || WHOLE.test(n) || saysWholeHouse(input.text)) return 'house';
  if (OWN.test(n)) return 'own';
  if (PART.test(n)) return 'part';
  return null;
}

async function report(ports: Ports, state: DialogState, resident: Resident, o: OutageInfo, before: Reply[]): Promise<Outcome> {
  const d = state.draft!;
  const done = await ports.report(d, state.seq + 1);
  // В словах не всё понятно, или отключение завершили, пока житель отвечал: обычная заявка, связь проверят при сохранении.
  if (!done) return advance({ ...state, draft: { ...d, outage: { id: o.id, answer: 'check' } } }, resident, [...before, TO_PERSON]);
  const known: Partial<Resident> = { lastAddress: d.house, ...(d.phone ? { phone: d.phone } : {}) };
  return { state: { step: 'idle', draft: null, seq: state.seq + 1, ask: afterOutage(done.number) }, replies: [...before, saved(done.number, o)], resident: known };
}

/** Житель ответил о масштабе. Часть дома отключена, а он говорит про подъезд — подходит ли, решит диспетчер. */
export async function onScale(ports: Ports, state: DialogState, resident: Resident, answer: OutageAnswer, said: string | null = null): Promise<Outcome> {
  const d = { ...state.draft!, ...(said ? { problem: `${state.draft!.problem}. ${said}` } : {}) };
  const o = d.kind && d.house ? await ports.outage(d.kind, d.house.houseId) : null;
  if (!o) return advance({ ...state, draft: { ...d, outage: undefined } }, resident);
  if (answer === 'house' && !o.part) return report(ports, { ...state, draft: { ...d, outage: { id: o.id, answer } } }, resident, o, []);
  const mine = o.part && answer !== 'own' ? 'check' : answer;
  return advance({ ...state, draft: { ...d, outage: { id: o.id, answer: mine } } }, resident);
}

/**
 * После любого шага: известны неисправность и дом — проверить отключение. Уже отвеченное не переспрашивается.
 * Новый вопрос заменяет последний ответ (следующий шаг заявки), прежние остаются.
 */
export async function withOutage(ports: Ports, out: Outcome, before: DialogState, resident: Resident): Promise<Outcome> {
  const d = out.state.draft;
  if (!d?.problem || !d.kind || !d.house || d.number !== undefined || plainFault(d)) return out;
  // Подозрение на беду — сначала ответ об опасности, об отключении спросим следом.
  if (out.state.step === 'hazard' && suspicious(d)) return out;
  const moved = before.draft?.house && before.draft.house.houseId !== d.house.houseId;
  if (d.outage?.answer && !moved) return out;
  const o = await ports.outage(d.kind, d.house.houseId);
  if (!o) return d.outage ? advance({ ...out.state, draft: { ...d, outage: undefined } }, resident) : out;
  const head = out.replies.slice(0, -1);
  if (o.overdue) {
    const draft = { ...d, outage: { id: o.id, answer: 'check' as const } };
    return { ...out, ...advance({ ...out.state, draft }, resident, [...head, OVERDUE(o)]) };
  }
  if (!o.part && saysWholeHouse(d.problem)) {
    const state = { ...out.state, draft: { ...d, outage: { id: o.id, answer: 'house' as const } } };
    return report(ports, state, { ...resident, ...out.resident }, o, [...head, reply(told(o))]);
  }
  return { ...out, state: { ...out.state, step: 'outage_scale', draft: { ...d, outage: { id: o.id, answer: null } } }, replies: [...head, askScale(o)] };
}
