// Слова диспетчера для работника, который заявку ещё не принял. Их видят и те, кому заявка не достанется, поэтому
// сведений о жителе в них быть не должно (решение владельца 23.12.2026). Текст жителя сюда сам не подставляется.
import type { PoolClient } from 'pg';
import { conflict, HttpError } from '../../../http/errors.ts';
import { placedOf } from '../../dangers/index.ts';
import { ABOUT_PEOPLE, saidMentions, samePlace, whereIs, worsens } from '../../hazard/index.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/tasks.ts';
import { bumpVersion } from '../repo/waits.ts';
import { ensure } from './access.ts';
import { lockVisible } from './actions.ts';
import { noticeDanger } from './danger.ts';
import { lockHousesForRecheck } from './emergency.ts';
import { waitsCheck } from './outage-move.ts';
import { statusRu } from './rules.ts';

/** Пять цифр подряд, хоть и через пробел или дефис, — похоже на телефон: городские номера в Сибае пятизначные. */
const PHONE = /(?:\d[\s().+-]*){5,}/;
const FLAT = /(?<![а-яё])кв(?:артир[а-яё]*|-р[а-яё]*)?[\s.№]*\d/i;

export const isPrivate = (text: string): boolean => PHONE.test(text) || FLAT.test(text);

/** Текст без крайних пробелов; пустой — его нет. Телефон и квартиру не принимаем. */
export function cleanNote(text: string | null | undefined): string | null {
  const note = text?.trim() || null;
  if (note && isPrivate(note)) {
    throw new HttpError(400, 'private_in_note', 'Уберите телефон и квартиру: этот текст видят и те, кто заявку ещё не принял. Принявший увидит их в карточке');
  }
  return note;
}

/**
 * Диспетчер пересказал работнику опасность, о которой по этой заявке уже зовут: второй раз не зовём. Другое место, «стало хуже»
 * и пострадавшие — новость, даже если о такой опасности уже знают.
 */
async function retold(db: PoolClient, task: repo.Task, note: string): Promise<boolean> {
  const said = saidMentions(note);
  if (!said.length || worsens(note, [task.description]) || said.some((m) => ABOUT_PEOPLE.includes(m.kind))) return false;
  const open = (await placedOf(db, { subject: task.emergencyGroup ?? task.id })).filter((d) => d.open);
  return said.every((m) => open.some((d) => d.kind === m.kind && (!m.place || samePlace(whereIs(m.place, task.address), d.where))));
}

export async function setOfferNote(db: PoolClient, me: Principal, id: string, text: string | null): Promise<repo.Task> {
  // Названная опасность может поднять «возможную аварию»: дом занимается раньше заявки, как при любой правке.
  await lockHousesForRecheck(db, [(await repo.getTask(db, id))?.address.houseId ?? null]);
  const task = await lockVisible(db, me, id);
  ensure(me, 'tasks.assign', task);
  if (task.status !== 'new') throw conflict(`Заявка ${statusRu(task.status)}: её исполнитель видит всё описание`, 'bad_status');
  if (waitsCheck(task)) throw conflict('Сначала решите, связана ли заявка с отключением', 'outage_check');
  const note = cleanNote(text);
  if (note === task.offerNote) return task;
  await repo.setOfferNote(db, id, note);
  await bumpVersion(db, id);
  const danger = note && !(await retold(db, task, note)) ? await noticeDanger(db, task, { description: note, before: task.offerNote }) : null;
  const details = { removed: note === null, ...(danger ?? {}) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.offer_note', objectType: 'task', objectId: id, details });
  return (await repo.getTask(db, id))!;
}
