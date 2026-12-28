// Правка адреса и описания открытой заявки (договор 0.34.0): опечатка диспетчера, житель уточнил адрес.
import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import { worseForHouse } from '../../hazard/index.ts';
import { canonicalHouseId, resolveHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import { clearMismatch } from '../repo/attention.ts';
import * as repo from '../repo/tasks.ts';
import { lockVisible } from './actions.ts';
import { ensure } from './access.ts';
import { bothDangers, noticeDanger } from './danger.ts';
import { checkEmergency, joinAfterClassify, lockHousesForRecheck } from './emergency.ts';
import { closeOpen, type Who } from './handover-note.ts';
import { placeFor, placeUnknown, type Place } from './insert.ts';
import { dangerMoved, raiseLeftBehind } from './left-behind.ts';
import { noPlace, withoutPlaceLines } from './no-place.ts';
import { deliveryOf } from './deliver.ts';
import { restartDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { needsRematch, rematch } from './outage-move.ts';
import { statusRu } from './rules.ts';

export interface EditInput {
  address?: repo.TaskAddress;
  description?: string | null;
  expectedVersion?: number;
}

const OPEN = ['new', 'assigned', 'in_progress'];

/** Адрес одной строкой для истории: «Ленина, 12, кв. 5». */
export function addressLine(a: repo.TaskAddress): string {
  const flat = a.premise?.trim();
  const entrance = a.entrance?.trim();
  return `${a.text}${entrance ? `, подъезд ${entrance}` : ''}${flat ? (/^кв/i.test(flat) ? `, ${flat}` : `, кв. ${flat}`) : ''}`;
}

/**
 * Новое место (служба и причина «нужен человек») после смены дома — только пока задачу никто не трогал: новая, без исполнителя,
 * а служба та, что ядро само выбрало для прежнего дома. Иначе служба остаётся (её выбрал человек).
 */
async function serviceAfterMove(db: PoolClient, task: repo.Task, houseId: string | null): Promise<Place | null> {
  if (task.status !== 'new' || task.assigneeId || task.quiet || task.outage) return null;
  const wt = task.workTypeId ? await getWorkType(db, task.workTypeId) : null;
  const first = noPlace(task.address);
  const before = first ? await placeUnknown(db, wt) : await placeFor(db, wt, null, task.address.houseId ?? null);
  // Тема не распознана — заявка бота остаётся у диспетчера, какой бы дом ни назвали.
  if (before.service.id !== task.serviceId || (first && !wt)) return null;
  const after = await placeFor(db, wt, null, houseId);
  if (after.service.id === before.service.id && after.attention === before.attention) return null;
  return { service: after.service, attention: after.attention ?? (wt ? undefined : 'unknown_topic') };
}

export async function edit(db: PoolClient, me: Principal, id: string, input: EditInput): Promise<repo.Task> {
  if (input.address === undefined && input.description === undefined) throw badRequest('Нечего менять: нужен адрес или описание');
  const given = input.address?.houseId;
  const target = input.address ? (given ? await canonicalHouseId(db, given) : await resolveHouse(db, input.address.text)) : null;
  // Правка может назвать опасность или снять связь с отключением: дома занимаются раньше задачи — в том же порядке, что у нового обращения.
  await lockHousesForRecheck(db, [(await repo.getTask(db, id))?.address.houseId ?? null, target ?? null]);
  const task = await lockVisible(db, me, id, input.expectedVersion);
  ensure(me, 'tasks.assign', task);
  if (!OPEN.includes(task.status)) throw conflict(`Задача ${statusRu(task.status)} — исправить нельзя`, 'task_closed');
  const address = input.address ? { ...input.address, houseId: target } : task.address;
  const description = input.description === undefined ? task.description : (input.description?.trim() || null);
  await applyEdit(db, me, task, address, description);
  await clearMismatch(db, id);
  return (await repo.getTask(db, id))!;
}

const houseOf = (a: repo.TaskAddress) => a.houseId ?? null;

function changesOf(task: repo.Task, address: repo.TaskAddress, description: string | null) {
  const changes: { field: string; from: string | null; to: string | null }[] = [];
  if (addressLine(address) !== addressLine(task.address) || houseOf(address) !== houseOf(task.address)) {
    changes.push({ field: 'address', from: addressLine(task.address), to: addressLine(address) });
  }
  if (description !== task.description) changes.push({ field: 'description', from: null, to: null });
  return changes;
}

/**
 * Новые адрес и описание вместе со всем, что из них следует: служба дома, опасность на новом месте, связь с отключением, подбор,
 * «возможная авария». Правит сотрудник или внешняя система (исправили запись звонка). Задачу и оба дома уже занял вызывающий.
 * source — дополнительные сведения для журнала.
 */
export async function applyEdit(
  db: PoolClient, by: Who, task: repo.Task, address: repo.TaskAddress, given: string | null, source: object = {},
): Promise<void> {
  const { id } = task;
  // Адреса не было, и вот он назван: это не переезд, строки «адрес неизвестен» больше не нужны. Принявшему сигнал об этом сообщат.
  const placed = noPlace(task.address) && !noPlace(address);
  const description = placed ? withoutPlaceLines(given) : given;
  const changes = changesOf(task, address, description);
  if (!changes.length) return;
  const moved = houseOf(address) !== houseOf(task.address);
  const place = moved ? await serviceAfterMove(db, task, houseOf(address)) : null;
  const away = moved || (!address.houseId && address.text !== task.address.text) ? await dangerMoved(db, task, houseOf(address)) : null;
  const named = description !== task.description ? await noticeDanger(db, task, { description }) : null;
  const danger = bothDangers(named, away?.danger ?? null);
  await repo.setTextFields(db, id, address, description);
  const urgent = danger !== null || (isUrgent(task) && !away?.left);
  let assigneeId: string | null = null;
  let service = place?.service;
  const waiting = needsRematch(task, address, description);
  if (waiting) {
    ({ service, assigneeId } = await rematch(db, by, { ...task, hazard: danger?.hazard ?? task.hazard, emergency: danger !== null || task.emergency }, address, description));
  } else if (place) {
    if (place.service.id !== task.serviceId) await closeOpen(db, by, id);
    const d = await deliveryOf(db, place.service, place.attention);
    await repo.setService(db, id, place.service.id, d);
    assigneeId = d.assigneeId;
    await restartDispatch(db, by.orgId, by.userId, id, d.dispatch && !urgent);
  } else if (task.dispatch && !urgent && (moved || address.text !== task.address.text)) {
    // Другой дом — другая работа: согласившийся на прежний адрес должен решить заново. Квартира и текст подбор не меняют.
    await restartDispatch(db, by.orgId, by.userId, id, true);
  }
  const details = {
    changes, ...source, ...(placed ? { placed } : {}), ...(danger ?? {}),
    ...(service && service.id !== task.serviceId ? { fromServiceId: task.serviceId, serviceId: service.id, assigneeId } : {}),
  };
  await record(db, { orgId: by.orgId, actorId: by.userId, action: 'tasks.edit', objectType: 'task', objectId: id, details });
  const worse = worseForHouse(description, [task.description]);
  if (!waiting) await countAtHouse(db, by, { ...task, address }, { moved, danger: danger !== null, worse });
  const left = moved ? houseOf(task.address) : null;
  if (left && away) await raiseLeftBehind(db, by, task, left, away.parted);
}

/** Обращение теперь об этом доме: там могла уже идти авария или как раз набралось обращений на «возможную». Дом занят. */
async function countAtHouse(db: PoolClient, by: Who, task: repo.Task, c: { moved: boolean; danger: boolean; worse: boolean }): Promise<void> {
  const houseId = houseOf(task.address);
  if (!houseId || task.quiet || task.status === 'closed') return;
  const t = { id: task.id, houseId, worse: c.worse };
  if (!c.moved) return c.danger ? joinAfterClassify(db, by, t) : undefined;
  // Работа, которую организация выдала сама, обращением не считается.
  if (!task.fieldWork) await checkEmergency(db, by.orgId, by.userId, { ...t, receivedAt: new Date(task.receivedAt).toISOString() });
}
