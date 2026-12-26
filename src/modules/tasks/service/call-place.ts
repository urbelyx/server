// Оператор внешней системы исправил адрес записи, по которой у нас уже есть заявка: ехать надо по новому адресу, а не по прежнему.
import type { PoolClient } from 'pg';
import { canonicalHouseId, normalizeAddress, resolveHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { addressEdits, type AddressEdit } from '../repo/source-text.ts';
import * as repo from '../repo/tasks.ts';
import { print, type NewTaskFor } from './call-text.ts';
import { addressLine, applyEdit } from './edit.ts';
import { lockHousesForRecheck } from './emergency.ts';
import { keepWhole, withLine } from './long-text.ts';
import { reopenIfElsewhere } from './outage-link.ts';
import { isOver, lastContinuation } from './report-danger.ts';

type Address = repo.TaskAddress;
type By = { orgId: string; userId: string | null };
/** dangerous — в записи названа опасность. */
interface Read {
  address: Address;
  dangerous: boolean;
}

/** Адрес записи, который ядро уже учло, отпечатком. Из записи его ещё не меняли — тот, с которым заявка появилась. */
function seenPlace(task: repo.Task, edits: AddressEdit[]): string {
  return edits.filter((e) => e.source !== null).at(-1)?.source ?? print(edits[0]?.from ?? addressLine(task.address));
}

const inFlat = (v: string | null | undefined) => normalizeAddress(v ?? '').replace(/^(?:кв|квартира|подъезд|под|п) /u, '');
/** Дом неизвестен — сравниваются слова адреса. Тот же дом, записанный иначе, — не другое место. */
const sameHouse = (a: Address, b: Address) =>
  a.houseId && b.houseId ? a.houseId === b.houseId : normalizeAddress(a.text) === normalizeAddress(b.text);
const samePlace = (a: Address, b: Address) =>
  sameHouse(a, b) && inFlat(a.entrance) === inFlat(b.entrance) && inFlat(a.premise) === inFlat(b.premise);

const inHouse = async (db: PoolClient, a: Address): Promise<Address> => ({ ...a, houseId: a.houseId ? await canonicalHouseId(db, a.houseId) : null });
/** Дом записи: по связи с внешней системой, иначе по словам адреса — как у нового обращения. */
const inRecord = async (db: PoolClient, a: Address): Promise<Address> => (a.houseId ? inHouse(db, a) : { ...a, houseId: await resolveHouse(db, a.text) });

/** Адрес новой заявки взамен закрытой: исправленный в записи, а если его не трогали — прежний. */
export async function placeForNew(db: PoolClient, closed: repo.Task, address: Address): Promise<Address> {
  const seen = seenPlace(closed, await addressEdits(db, closed.id));
  return seen === print(addressLine(address)) ? closed.address : inRecord(db, address);
}

/**
 * Возвращает true, если место изменилось. Заявка получает новый адрес со всеми последствиями, как при правке диспетчером. Адрес
 * заявки уже исправил сотрудник — его правка остаётся, а новый адрес записи виден в описании. Телефон и текст — отдельно.
 */
export async function callPlaceChanged(
  db: PoolClient, by: By, before: repo.Task, c: Read, reopen: NewTaskFor | null,
): Promise<boolean> {
  const line = addressLine(c.address);
  if (before.quiet || seenPlace(before, await addressEdits(db, before.id)) === print(line)) return false;
  const found = await inRecord(db, c.address);
  // Дома занимаются раньше задачи — в том же порядке, что у нового обращения.
  await lockHousesForRecheck(db, [before.address.houseId ?? null, found.houseId ?? null]);
  const task = (await repo.getTaskForUpdate(db, before.id))!;
  const now = await inHouse(db, task.address);
  const to = { ...found, houseId: found.houseId ?? (sameHouse(now, found) ? now.houseId : null) };
  const byOutage = task.status === 'closed' && task.outage?.link === 'linked';
  if (isOver(task) && !(byOutage && reopen)) return overElsewhere(db, by, task, to, c, reopen);
  if (samePlace(now, to)) return false;
  const mark = { sourcePlace: print(line) };
  if ((await addressEdits(db, task.id)).some((e) => e.source === null)) return byOutage ? false : besideOurs(db, by, task, line, mark);
  const open = byOutage ? await reopenIfElsewhere(db, by, task, to) : task;
  await applyEdit(db, by, open, to, open.description, mark);
  return true;
}

/** Адрес заявки исправил сотрудник, а в записи он теперь третий: решает человек. */
async function besideOurs(db: PoolClient, by: By, task: repo.Task, line: string, mark: object): Promise<boolean> {
  const { description, rest } = withLine(task.description, `В записи звонка исправлен адрес: ${line}`);
  await repo.setTextFields(db, task.id, task.address, description);
  if (rest) await keepWhole(db, task, 'В записи звонка исправлен адрес', line);
  const details = { changes: [{ field: 'description', from: null, to: null }], ...mark };
  await record(db, { orgId: by.orgId, actorId: by.userId, action: 'tasks.edit', objectType: 'task', objectId: task.id, details });
  return true;
}

/**
 * Заявка уже закрыта. Её продолжили новой — адрес исправляется там. Нет — а в записи опасность и другой дом: на новом месте её
 * никто не проверял, заводится новая заявка. Остальное закрытую заявку не касается.
 */
async function overElsewhere(
  db: PoolClient, by: By, task: repo.Task, to: Address, c: Read, reopen: NewTaskFor | null,
): Promise<boolean> {
  const next = await lastContinuation(db, task.id);
  if (next && !isOver(next)) return callPlaceChanged(db, by, next, c, null);
  if (!reopen || !c.dangerous || sameHouse(await inHouse(db, (next ?? task).address), to)) return false;
  const details = { changes: [], continuedAs: await reopen(task) };
  await record(db, { orgId: by.orgId, actorId: by.userId, action: 'tasks.edit', objectType: 'task', objectId: task.id, details });
  return true;
}
