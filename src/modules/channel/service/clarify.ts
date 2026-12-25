// Уточнения жителя по заявке об опасности, которая уже у диспетчера: адрес, квартира и телефон — в поля заявки, остальные слова и фото —
// сообщением в неё же. Новой заявки и второй тревоги из этого не получается.
import type { PoolClient } from 'pg';
import { clarifyByResident, saysDanger, withMaybe } from '../../tasks/index.ts';
import { PROGRAM_LINES } from '../../outages/index.ts';
import { recentTasks } from '../repo/links.ts';
import { ownTask } from '../repo/messages.ts';
import { addToRequest } from './requests.ts';
import type { DialogRef } from './ports.ts';
import type { AddResult, Clarification } from './types.ts';

/** Что житель ответил об опасности, строкой в описании заявки. */
export const HAZARD_LINE = {
  yes: 'Житель: есть опасность или ущерб.', unknown: 'Опасность: житель не знает — уточнить.', no: PROGRAM_LINES.hazardNo,
  none: 'На вопрос об опасности житель не ответил — проверьте.',
};
/** То же — сообщением в уже поданную заявку. */
export const ANSWERED = { yes: 'Ответ на вопрос об опасности: да', no: 'Ответ на вопрос об опасности: нет', unknown: 'Ответ на вопрос об опасности: не знаю' };
const HAZARD_LINES = new Set<string>(Object.values(HAZARD_LINE));

/** Место, где не нужна квартира. */
export const COMMON_LINE = 'Место: подъезд, подвал или двор.';
/** Житель замолчал, не ответив на вопросы бота (решение владельца 24.12.2026, правило 5). */
export const SILENT_LINE = 'Житель не завершил обращение.';

function describe(now: string | null, c: Clarification): string | null {
  const text = c.options && !c.house ? withMaybe(now, c.options) : now;
  const lines = (text ?? '').split('\n').filter((l) => l !== SILENT_LINE && !(c.hazard && HAZARD_LINES.has(l)));
  if (c.hazard) lines.push(c.byAi ? PROGRAM_LINES.hazardByAi : HAZARD_LINE[c.hazard]);
  if (c.common && !lines.includes(COMMON_LINE)) lines.push(COMMON_LINE);
  return lines.join('\n').trim() || null;
}

/** Адрес, который житель назвал, а в заявку он не попал: диспетчер уже указал свой. Решает человек. */
const said = (c: Clarification) => {
  const place = [c.house?.text, c.flat && `кв. ${c.flat}`].filter(Boolean).join(', ');
  return [c.said, place && `Адрес: ${place}`].filter(Boolean).join('. ');
};

export async function clarify(db: PoolClient, ref: DialogRef, number: number, c: Clarification): Promise<AddResult> {
  const id = await ownTask(db, ref.residentId, number);
  if (!id) return 'none';
  const r = await clarifyByResident(db, { orgId: ref.orgId, userId: ref.actorId }, id, {
    house: c.house && { houseId: c.house.houseId, text: c.house.text }, premise: c.flat, phone: c.phone, describe: (now) => describe(now, c),
  });
  if (r === 'closed') {
    const near = (await recentTasks(db, ref.residentId)).map((t) => t.taskId);
    return c.hazard === 'yes' || (await saysDanger(db, id, c.said ?? '', near)) ? 'danger' : 'closed';
  }
  const text = (r === 'kept' ? said(c) : c.said) || (c.hazard ? ANSWERED[c.hazard] : '');
  const danger = c.hazard === 'yes' ? { danger: c.byAi ? 'assistant' as const : 'resident' as const } : {};
  return text || c.photos?.length ? addToRequest(db, ref, number, { kind: 'message', text, photos: c.photos ?? [], ...danger }) : 'added';
}
