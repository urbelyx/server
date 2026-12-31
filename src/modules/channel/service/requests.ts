// Что житель делает с поданной заявкой: дописать, приложить фото, попросить связаться, оценить. Чужие номера не открываются.
import type { PoolClient } from 'pg';
import { continuesDanger } from '../../hazard/index.ts';
import { getService } from '../../services/index.ts';
import { contactsForHouse, placeOfHouse } from '../../houses/index.ts';
import { record, type JournalAction } from '../../journal/index.ts';
import { additionOf } from '../../outages/index.ts';
import { dangerSaid, dangersIn, lockForResident, recheckAddition, returnFromOutage, saysDanger, setResidentWaiting, taskBriefs } from '../../tasks/index.ts';
import { lastDone, markNotified, recentTasks } from '../repo/links.ts';
import * as repo from '../repo/messages.ts';
import { attachPhotos } from '../repo/photos.ts';
import type { AddResult, RateResult, RequestAddition, TalkPorts } from './types.ts';
import type { DialogRef } from './ports.ts';

const TEXT_MAX = 2000;
const cut = (t: string) => t.trim().slice(0, TEXT_MAX).trim();

async function own(db: PoolClient, ref: DialogRef, number: number) {
  const id = await repo.ownTask(db, ref.residentId, number);
  return id ? ((await taskBriefs(db, [id]))[0] ?? null) : null;
}

const journal = (db: PoolClient, ref: DialogRef, taskId: string, action: JournalAction, details: Record<string, unknown>) =>
  record(db, { orgId: ref.orgId, actorId: ref.actorId, action, objectType: 'task', objectId: taskId, details });

/** «Запах ещё чувствуется» в словах по одной заявке бывает и о газе из другой: для тревоги важны все недавние заявки жителя. */
const recentIds = async (db: PoolClient, ref: DialogRef) => (await recentTasks(db, ref.residentId)).map((t) => t.taskId);

export async function addToRequest(db: PoolClient, ref: DialogRef, number: number, a: RequestAddition): Promise<AddResult> {
  const id = await repo.ownTask(db, ref.residentId, number);
  if (!id) return 'none';
  await lockForResident(db, id);
  const task = (await taskBriefs(db, [id]))[0]!;
  const near = await recentIds(db, ref);
  const byOutage = task.status === 'closed' && task.resolution === 'outage';
  if (!byOutage && (task.status === 'closed' || task.status === 'cancelled')) return (await saysDanger(db, task.id, a.text, near)) ? 'danger' : 'closed';
  if (a.kind === 'call_request' && (await repo.callPending(db, task.id))) return 'already';
  const messageId = await repo.insertMessage(db, { orgId: ref.orgId, taskId: task.id, side: 'resident', kind: a.kind, text: cut(a.text) || null });
  const photos = await attachPhotos(db, messageId, a.photos);
  const about = additionOf(a.text, a.photos.length > 0 || a.kind === 'call_request');
  const danger = byOutage && (await saysDanger(db, task.id, a.text, near));
  const verdict = byOutage ? await returnFromOutage(db, ref.actorId, task.id, { about, danger }) : null;
  // «Спасибо» к закрытому обращению читать некому и незачем.
  if (!byOutage || Object.keys(about).length || danger) await setResidentWaiting(db, task.id, true);
  const named = await dangerSaid(db, task.id, a.text, near);
  // Текст жителя в журнал не пишется — только что он был, есть ли признак опасности и о чём он для отключения.
  await journal(db, ref, task.id, 'tasks.resident_message', { kind: a.kind, length: a.text.length, photos, about, ...(named ?? {}) });
  if (verdict === 'stays') return 'noted';
  if (verdict) {
    // О новом закрытии жителю сообщат снова.
    await markNotified(db, task.id, 'new');
    return verdict === 'repair' ? 'returned' : 'asked';
  }
  if (Object.keys(about).length) await recheckAddition(db, ref.actorId, task.id);
  return 'added';
}

/** Фото, присланные вместе с заявкой: первым сообщением переписки. Заявка новая — отметка «житель написал» не нужна. */
export async function photosWithRequest(db: PoolClient, ref: DialogRef, taskId: string, photos: string[]): Promise<void> {
  if (photos.length === 0) return;
  const messageId = await repo.insertMessage(db, { orgId: ref.orgId, taskId, side: 'resident', text: null });
  const attached = await attachPhotos(db, messageId, photos);
  // Фото смотрит человек: списком такое обращение с отключением не связать.
  await journal(db, ref, taskId, 'tasks.resident_message', { kind: 'message', length: 0, first: true, photos: attached, about: { unclear: true } });
}

async function rate(db: PoolClient, ref: DialogRef, number: number, score: number): Promise<RateResult> {
  const task = await own(db, ref, number);
  if (!task) return 'none';
  if (task.status !== 'closed') return 'not_closed';
  if (!(await repo.insertRating(db, { orgId: ref.orgId, taskId: task.id, residentId: ref.residentId, score }))) return 'already';
  await journal(db, ref, task.id, 'tasks.resident_rated', { score });
  return 'saved';
}

async function rateComment(db: PoolClient, ref: DialogRef, number: number, text: string): Promise<boolean> {
  const task = await own(db, ref, number);
  const comment = cut(text);
  if (!task || !comment) return false;
  if (await repo.setRatingComment(db, task.id, comment)) await setResidentWaiting(db, task.id, true);
  return saysDanger(db, task.id, text, await recentIds(db, ref));
}

/** Отзыв словами: заявка остаётся закрытой, слова и фото видны в её переписке. */
async function feedback(db: PoolClient, ref: DialogRef, number: number, said: { text: string; photos: string[] }, waiting: boolean): Promise<void> {
  const task = await own(db, ref, number);
  if (!task) return;
  await lockForResident(db, task.id);
  const messageId = await repo.insertMessage(db, { orgId: ref.orgId, taskId: task.id, side: 'resident', text: cut(said.text) || null });
  const photos = await attachPhotos(db, messageId, said.photos);
  if (waiting || photos > 0) await setResidentWaiting(db, task.id, true);
  await journal(db, ref, task.id, 'tasks.resident_message', { kind: 'message', length: said.text.length, photos, feedback: true });
}

async function dangerNear(db: PoolClient, ref: DialogRef, text: string) {
  if (!continuesDanger(text)) return null;
  for (const { taskId, number } of await recentTasks(db, ref.residentId)) {
    const [kind] = await dangersIn(db, taskId, text);
    if (kind) return { number, kind };
  }
  return null;
}

export function dbTalkPorts(db: PoolClient, ref: DialogRef): TalkPorts {
  return {
    addToRequest: (number, a) => addToRequest(db, ref, number, a),
    dangerNear: (text) => dangerNear(db, ref, text),
    lastDone: () => lastDone(db, ref.residentId),
    feedback: (number, said, waiting) => feedback(db, ref, number, said, waiting),
    rate: (number, score) => rate(db, ref, number, score),
    rateComment: (number, text) => rateComment(db, ref, number, text),
    requestPlace: async (number) => {
      const t = await own(db, ref, number);
      return t?.houseId ? { house: { houseId: t.houseId, text: t.addressText }, flat: t.premise, phone: t.phone } : null;
    },
    houseService: async (houseId) => {
      const partner = await contactsForHouse(db, houseId, null);
      if (partner) return { title: partner.title, phone: partner.phone };
      const id = (await placeOfHouse(db, houseId, null)).serviceId;
      const s = id ? await getService(db, id) : null;
      return s ? { title: s.title, phone: s.phone } : null;
    },
  };
}
