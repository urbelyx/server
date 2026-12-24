// Дубль отменили, потому что о той же опасности была другая заявка, а у той исправили дом: на прежнем месте никто ничего не проверил.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import { leftBehind } from '../repo/left-behind.ts';
import * as repo from '../repo/tasks.ts';
import type { Who } from './handover-note.ts';
import { continuedText } from './call-text.ts';
import { insertPlanned, resolveService } from './insert.ts';
import { dueAt } from './rules.ts';

const DAY_MIN = 24 * 60;

/** Опасность прежнего дома houseId продолжает новая заявка: отменённую никто не увидит. Вызывать, когда заявка moved уже о новом доме. */
export async function raiseLeftBehind(db: PoolClient, by: Who, moved: repo.Task, houseId: string): Promise<void> {
  for (const { id, kinds } of await leftBehind(db, moved.id, houseId)) {
    const over = (await repo.getTask(db, id))!;
    const wt = over.workTypeId ? await getWorkType(db, over.workTypeId) : null;
    const now = new Date();
    const why = `Ту заявку отменили, потому что о том же была №${moved.number}, но у неё исправили адрес. Здесь ещё не проверяли.`;
    const continuedAs = await insertPlanned(db, by.orgId, by.userId, {
      workTypeId: wt?.id ?? null, service: await resolveService(db, over.serviceId), title: over.title,
      description: `${continuedText(over.number, over.description ?? over.title)}\n${why}`, address: over.address, applicantPhone: over.applicantPhone,
      source: { kind: 'manual', externalId: null }, dueAt: dueAt(now, wt?.dueMinutes ?? DAY_MIN), receivedAt: now.toISOString(), externalDueAt: null,
      originalText: over.originalText ?? over.description, dangers: kinds,
    });
    const details = { changes: [], continuedAs };
    await record(db, { orgId: by.orgId, actorId: by.userId, action: 'tasks.edit', objectType: 'task', objectId: over.id, details });
  }
}
