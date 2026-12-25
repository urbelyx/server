// Движок диалога с жителем: вход — событие, выход — новое состояние и ответы. Без базы и сети (всё через порты).
import { follow, lateYes, raise, withoutDrop } from './alarm.ts';
import { onButton, onContact, settlePartner } from './engine-buttons.ts';
import { onText } from './engine-text.ts';
import { closedText, isUrgent } from './hours.ts';
import { unanswered } from './flow.ts';
import { besideAnswer, onScale, scaleAnswer, withOutage } from './outage-talk.ts';
import { menu, reply, T } from './replies.ts';
import { dropStale, knownDanger, leaveTalk, photoOnly, talkButton, talkText, withPhotos } from './talk.ts';
import { TT } from './talk-replies.ts';
import type { DialogState, Hint, Input, Outcome, Ports, Resident } from './types.ts';

async function onMessage(ports: Ports, state: DialogState, resident: Resident, text: string, photos: string[], hint: Hint | null): Promise<Outcome> {
  const talk = await talkText(ports, state, resident, text, photos);
  if ('replies' in talk) return talk;
  const s = talk;
  if (photos.length > 0 && !text.trim()) return photoOnly(ports, s, resident, photos, '');
  // Заявка об опасности уже у диспетчера: слова уйдут в неё же (follow).
  const danger = s.draft?.number === undefined ? await knownDanger(ports, s, text, photos) : null;
  if (danger) return danger;
  const out = await onText(ports, s.draft && photos.length > 0 ? { ...s, draft: withPhotos(s, photos) } : s, resident, text, hint, photos);
  if (s.draft || photos.length === 0) return out;
  if (out.state.draft) return { ...out, state: { ...out.state, draft: withPhotos(out.state, photos) } };
  // Подпись к фото ничего не объяснила («вот») — вопрос про само фото.
  if (out.replies[0] === T.notUnderstood) return photoOnly(ports, s, resident, photos, text);
  return { ...out, state: { ...out.state, held: { text, photos } } };
}

async function onAction(ports: Ports, state: DialogState, resident: Resident, action: string): Promise<Outcome> {
  // «Дополнить» заявку, про которую бот и так спрашивает, — повторить вопрос: в ответе может быть адрес.
  if (state.draft?.number !== undefined && action === `add:${state.draft.number}`) return onButton(ports, leaveTalk(state), resident, 'resume');
  const talk = await talkButton(ports, state, resident, action);
  if (talk) return talk;
  const s = leaveTalk(state);
  const late = action === 'hz:yes' ? await lateYes(ports, s) : null;
  if (late) return late;
  if (action === 'new' && state.held) return onButton(ports, { ...s, draft: withPhotos(s, state.held.photos) }, resident, action);
  return onButton(ports, s, resident, action);
}

async function route(ports: Ports, state: DialogState, resident: Resident, input: Input): Promise<Outcome> {
  switch (input.kind) {
    case 'started':
      return { state, replies: [{ ...menu(Boolean(state.draft), resident.accounts), text: `${T.greeting} ${menu(false).text}` }] };
    case 'button':
      return onAction(ports, state, resident, input.action);
    case 'contact':
      return onContact(leaveTalk(state), resident, input.phone, input.verified ?? false);
    case 'attachment':
      return { state, replies: [input.image ? TT.photoFailed : TT.onlyPhotos] };
    case 'text':
      return onMessage(ports, state, resident, input.text, input.photos ?? [], input.hint ?? null);
  }
}

export async function handle(ports: Ports, state: DialogState, resident: Resident, input: Input): Promise<Outcome> {
  const before = dropStale(state);
  const scale = scaleAnswer(before, input);
  const talked = scale ? await onScale(ports, before, resident, scale, besideAnswer(input)) : await withOutage(ports, await route(ports, before, resident, input), before, resident);
  // Чужой дом: контакты — после вопроса об отключении, иначе житель не узнает его причину и срок.
  const settled = await settlePartner(ports, talked);
  // Опасность, какой бы шаг ни шёл: сначала уточнения к уже поднятой тревоге, потом новая.
  const told = await follow(ports, before, input, settled, resident, (s) => handle(ports, s, resident, input));
  const out = withoutDrop(await raise(ports, before, told, resident));
  // Фото, про которое спросили «к какой заявке», ждёт только один ответ — в чужую заявку потом не попадёт.
  if (out.state.held && out.state.held === before.held) out.state = { ...out.state, held: undefined };
  // Вопрос об опасности задан — с этой минуты молчание жителя само приведёт сообщение к диспетчеру (unanswered.ts).
  const d = out.state.draft;
  if (d && d.number === undefined) out.state = { ...out.state, draft: { ...d, asked: (out.state.step === 'hazard' || d.asked) && unanswered(d) ? true : undefined } };
  // Приём закрыт: сказать сразу, как начали заявку, а не в конце.
  if (!before.draft && out.state.draft && out.state.step !== 'outage_scale' && !isUrgent(out.state.draft)) {
    const closed = await closedText(ports);
    if (closed) out.replies.unshift(reply(`${closed}\n\nЗаявку можно подготовить сейчас — я её сохраню.`));
  }
  return out;
}
