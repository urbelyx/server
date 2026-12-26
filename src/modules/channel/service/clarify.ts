// Уточнения жителя по заявке об опасности, которая уже у диспетчера: адрес, квартира и телефон — в поля заявки, остальные слова и фото —
// сообщением в неё же. Новой заявки и второй тревоги из этого не получается.
import type { PoolClient } from 'pg';
import { flatText } from '../../hazard/index.ts';
import { clarifyByResident, saysDanger, withMaybe } from '../../tasks/index.ts';
import { recentTasks } from '../repo/links.ts';
import { ownTask } from '../repo/messages.ts';
import { addToRequest } from './requests.ts';
import type { DialogRef } from './ports.ts';
import type { AddResult, Clarification } from './types.ts';

/** Место, где не нужна квартира. */
export const COMMON_LINE = 'Место: подъезд, подвал или двор.';
/** Житель замолчал, не ответив на вопросы бота (решение владельца 24.12.2026, правило 5). */
export const SILENT_LINE = 'Житель не завершил обращение.';

function describe(now: string | null, c: Clarification): string | null {
  const text = c.options && !c.house ? withMaybe(now, c.options) : now;
  const lines = (text ?? '').split('\n').filter((l) => l !== SILENT_LINE);
  if (c.common && !lines.includes(COMMON_LINE)) lines.push(COMMON_LINE);
  return lines.join('\n').trim() || null;
}

/** Адрес, который житель назвал, а в заявку он не попал: диспетчер уже указал свой. Решает человек. */
const said = (c: Clarification) => {
  const place = [c.house?.text, flatText(c.flat)].filter(Boolean).join(', ');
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
    return (await saysDanger(db, id, c.said ?? '', near)) ? 'danger' : 'closed';
  }
  const text = r === 'kept' ? said(c) : (c.said ?? '');
  return text || c.photos?.length ? addToRequest(db, ref, number, { kind: 'message', text, photos: c.photos ?? [] }) : 'added';
}
