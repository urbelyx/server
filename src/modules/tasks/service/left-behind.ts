// У заявки с живой аварией исправили дом: опасность едет с ней, а прежний дом не остаётся без внимания.
import type { PoolClient } from 'pg';
import {
  heirOf, markOf, mergeInto, notPlain, openOf, orphansAt, placedOf, separate, sharedOf, touch, type PlacedDanger,
} from '../../dangers/index.ts';
import type { HazardKind } from '../../hazard/index.ts';
import { record } from '../../journal/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import { dangerState, markDanger, neighbours, setHazard } from '../repo/dangers.ts';
import { emergencyActive } from '../repo/emergency.ts';
import * as repo from '../repo/tasks.ts';
import type { Who } from './handover-note.ts';
import { continuedText } from './call-text.ts';
import { dangerOf, openKinds, type Danger } from './danger.ts';
import { insertPlanned, resolveService } from './insert.ts';
import { fits, keepWhole, shorten } from './long-text.ts';
import { noPlace } from './no-place.ts';
import { dueAt } from './rules.ts';

const DAY_MIN = 24 * 60;
const MOVED = 'У заявки исправили адрес: она о другом месте';

export interface MovedDanger {
  danger: Danger | null;
  /** Заявка была в группе только из-за числа обращений по прежнему дому: дальше она обычная. */
  left: boolean;
  /** Опасности прежнего дома, о которых говорила и эта заявка: теперь о них говорят только остальные. */
  parted: string[];
}

/** Общие опасности остаются у прежнего дома, заявка уносит свою запись о каждой. Другие заявки уже о том же новом доме — ничего не меняется. */
async function part(db: PoolClient, taskId: string, houseId: string | null): Promise<string[]> {
  const parted: string[] = [];
  for (const { id, reportIds } of await sharedOf(db, taskId)) {
    const others = (await placedOf(db, { dangerId: id })).filter((d) => d.taskId !== taskId);
    if (others.every((d) => d.houseId === houseId)) continue;
    await separate(db, id, reportIds, null, MOVED);
    parted.push(id);
  }
  return parted;
}

/**
 * Принявший сигнал поехал бы по прежнему адресу, а соседи по группе — о другом доме: заявка выходит со своими опасностями, о новом
 * месте зовёт новый сигнал, прежний остаётся за остальными. Ещё никто не принял и заявка одна — сигнал тот же, но всех зовут снова.
 * Адреса до этого не было вовсе — тоже тот же: принявший его и ждал, об адресе ему сообщает сам сигнал (modules/signals).
 */
export async function dangerMoved(db: PoolClient, task: repo.Task, houseId: string | null): Promise<MovedDanger> {
  if (task.quiet) return { danger: null, left: false, parted: [] };
  const near = await neighbours(db, task.id, houseId);
  if (!(await emergencyActive(db, task.id))) {
    // Авария прежнего дома позади, заявка от неё уходит: иначе новая опасность здесь зазвучала бы сигналом о прежнем доме.
    if (near.elsewhere) await setHazard(db, task.id, null, true);
    return { danger: null, left: false, parted: [] };
  }
  const s = await dangerState(db, task.id);
  const kinds = await openKinds(db, task.id);
  if (!kinds.length) {
    if (near.unclosed) {
      await notPlain(db, task.id);
      await setHazard(db, task.id, null, true);
    }
    return { danger: null, left: near.unclosed, parted: [] };
  }
  const first = noPlace(task.address);
  const split = first ? near.elsewhere : s.heard || near.unclosed;
  const parted = await part(db, task.id, houseId);
  const own = (await openOf(db, task.id)).filter((d) => d.kind !== 'requests');
  await touch(db, own.map((d) => d.id), first && !split ? null : 'alert');
  await markDanger(db, task.id, markOf(kinds)!, split, true);
  return { danger: dangerOf(own.map((d) => ({ id: d.id, kind: d.kind as HazardKind, alert: true }))), left: false, parted };
}

/** О той же беде прежнего дома уже говорит другая открытая заявка: дальше опасность ведёт она. Возвращает опасности, которые вести некому. */
async function withoutHeir(db: PoolClient, moved: repo.Task, houseId: string, dangerIds: string[]): Promise<PlacedDanger[]> {
  const alone: PlacedDanger[] = [];
  for (const id of dangerIds) {
    const mine = await placedOf(db, { dangerId: id });
    const heir = heirOf(mine, (await placedOf(db, { houseId })).filter((d) => d.open));
    if (!heir) alone.push(mine[0]!);
    else {
      await mergeInto(db, id, heir, null, `У заявки №${moved.number} исправили адрес: о прежнем доме говорит другая заявка`);
      await touch(db, [heir], 'repeat');
    }
  }
  return alone;
}

/**
 * Дубль отменили, потому что о той же опасности была заявка moved, а она теперь о другом доме: на прежнем месте никто ничего не
 * проверил. Опасность продолжает новая заявка: отменённую никто не увидит. Вызывать, когда заявка moved уже о новом доме.
 */
export async function raiseLeftBehind(db: PoolClient, by: Who, moved: repo.Task, houseId: string, parted: string[]): Promise<void> {
  for (const { taskId, dangerIds } of await orphansAt(db, parted, houseId)) {
    const alone = await withoutHeir(db, moved, houseId, dangerIds);
    if (!alone.length) continue;
    const over = (await repo.getTask(db, taskId))!;
    const wt = over.workTypeId ? await getWorkType(db, over.workTypeId) : null;
    const now = new Date();
    const why = `Ту заявку отменили, потому что о том же была №${moved.number}, но у неё исправили адрес. Здесь ещё не проверяли.`;
    const text = continuedText(over.number, over.description ?? over.title);
    const whole = fits(`${text}\n${why}`);
    const continuedAs = await insertPlanned(db, by.orgId, by.userId, {
      workTypeId: wt?.id ?? null, service: await resolveService(db, over.serviceId), title: over.title,
      description: `${whole ? text : shorten(text, why.length + 1)}\n${why}`, address: over.address, applicantPhone: over.applicantPhone,
      source: { kind: 'manual', externalId: null }, dueAt: dueAt(now, wt?.dueMinutes ?? DAY_MIN), receivedAt: now.toISOString(), externalDueAt: null,
      originalText: over.originalText ?? over.description, carries: { taskId, dangers: alone.map((d) => ({ id: d.id, kind: d.kind as HazardKind })) },
    });
    if (!whole) await keepWhole(db, { orgId: by.orgId, id: continuedAs }, 'Полный текст', text);
    const details = { changes: [], continuedAs };
    await record(db, { orgId: by.orgId, actorId: by.userId, action: 'tasks.edit', objectType: 'task', objectId: over.id, details });
  }
}
