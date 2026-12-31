// Бот не понимает жителя (решение владельца 25.12.2026, правило 3): после двух неудач подряд — кнопка «Передать диспетчеру». Рассказ целиком уходит
// в «Прочитайте сами», ремонтной заявки из этого не получается. Туда же — ответ на уточняющий вопрос диспетчера.
import { namesDanger } from './hazard.ts';
import { closedText } from './hours.ts';
import { flatText } from '../../hazard/index.ts';
import { intentOf, type Intent } from './intent.ts';
import { B, menu, reply, T } from './replies.ts';
import { clip, normalize } from './text.ts';
import type { DialogState, Draft, Input, Outcome, Ports, Reply, Resident, Story } from './types.ts';

const OFFER_AFTER = 2;
/** Помним последние непонятые слова: в них, скорее всего, и дело. */
const REMEMBER = 5;
const STORY_MAX = 2000;
const HINT = 'Или нажмите «Передать диспетчеру»: он сам прочитает, что вы написали.';

/** «Или выберите: … Или нажмите …» подряд читается как повтор: остаётся одна подсказка, кнопки те же. */
const OR_CHOOSE = / Или выберите:$/u;

function withOffer(replies: Reply[]): Reply[] {
  const last = replies.at(-1);
  if (!last || replies.some((r) => r.buttons.some((row) => row.some((b) => b.action === 'pass')))) return replies;
  return [...replies.slice(0, -1), { text: `${last.text.replace(OR_CHOOSE, '')}\n\n${HINT}`, buttons: [...last.buttons, [B.pass]] }];
}

/** Считать неудачи подряд. Понял хоть что-то — счёт заново; просьба позвать человека после неудачи — тоже неудача. */
export function countMisses(before: DialogState, input: Input, out: Outcome): Outcome {
  if (input.kind !== 'text') return out;
  const { miss, ...rest } = out;
  const failed = miss || (before.misses && intentOf(normalize(input.text)) === 'human');
  if (!failed || out.state.draft?.number !== undefined) return { ...rest, state: { ...out.state, misses: undefined } };
  const misses = { n: (before.misses?.n ?? 0) + 1, said: [...(before.misses?.said ?? []), clip(input.text, 500)].slice(-REMEMBER) };
  return { ...rest, state: { ...out.state, misses }, replies: misses.n >= OFFER_AFTER ? withOffer(out.replies) : out.replies };
}

/** Всё, что житель успел рассказать, его словами. Чего он не называл, того здесь нет. */
function storyOf(d: Draft | null, said: string[]): string {
  const place = d?.house ? [d.house.text, flatText(d.flat)].filter(Boolean).join(', ') : d?.flat ? flatText(d.flat) : null;
  const rest = said.filter((s) => s.trim() && s !== d?.problem);
  const lines = [
    d?.problem ? clip(d.problem, 900) : null, place && `Адрес: ${place}`, d?.common ? 'Место: подъезд, подвал или двор' : null,
    ...(d?.problem || place ? rest.map((s) => `Ещё написал: ${s}`) : rest),
  ];
  return lines.filter(Boolean).join('\n').slice(0, STORY_MAX);
}

async function passed(ports: Ports, story: Story): Promise<Reply> {
  await ports.pass(story);
  const closed = await closedText(ports);
  return closed ? reply(`${T.passed.text}\n\n${closed}`, ...T.passed.buttons) : T.passed;
}

/** Нажали «Передать диспетчеру». Передавать нечего (кнопка старая, слова уже переданы) — меню. */
export async function passOn(ports: Ports, state: DialogState, resident: Resident): Promise<Outcome> {
  const d = state.draft;
  const text = storyOf(d, state.misses?.said ?? []);
  const photos = d?.photos ?? [];
  if (d?.number !== undefined || (!text && photos.length === 0)) return { state, replies: [menu(Boolean(d))] };
  const said = await passed(ports, { text, photos, phone: d?.phone ?? resident.phone });
  return { state: { ...state, step: 'idle', draft: null, misses: undefined }, replies: [said] };
}

/** Эти слова и во время ожидания ответа значат то же, что всегда. */
const COMMANDS = new Set<Intent | null>(['start', 'menu', 'cancel', 'human', 'thanks', 'greeting', 'status']);

/**
 * Диспетчер закрыл сообщение вопросом «уточните»: следующие слова жителя — ответ ему, вместе с тем, о чём шла речь. Опасность, команды и
 * начатая заявка идут своим порядком.
 */
export async function answerClarify(ports: Ports, state: DialogState, resident: Resident, text: string, photos: string[]): Promise<Outcome | null> {
  if (!state.clarify || state.draft || state.step !== 'idle' || namesDanger(text)) return null;
  if (!text.trim() ? photos.length === 0 : COMMANDS.has(intentOf(normalize(text)))) return null;
  const answer = text.trim() ? `Уточнил: ${text.trim()}` : 'Прислал фото.';
  const story = { text: `${state.clarify.story}\n${answer}`.slice(0, STORY_MAX), photos, phone: resident.phone };
  return { state: { ...state, clarify: undefined }, replies: [await passed(ports, story)] };
}
