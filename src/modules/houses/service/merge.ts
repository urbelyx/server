// Склейка домов и откат. Склеенный дом не удаляется: merged_into + active = false; всё записано в core.house_merges.
import { randomUUID } from 'node:crypto';
import type { Queryable } from '../../../db/pool.ts';
import { record } from '../../journal/index.ts';
import { moveNoticesHouse, restoreNoticesHouse } from '../../notices/index.ts';
import { moveTasksHouse, restoreTasksHouse } from '../../tasks/index.ts';
import * as repo from '../repo/merge.ts';
import { ownSections } from '../repo/scope.ts';
import { sectionPatterns } from './address.ts';
import { planMerges, summarize, type MergeGroup } from './merge-plan.ts';

export const REASON = 'Один дом в учётной системе заведён несколькими объектами';

/** Пробный прогон: план и числа «было → станет», без записи. */
export async function previewMerges(db: Queryable, withDisputed = false) {
  const houses = await repo.mergeCandidates(db);
  const sections = await ownSections(db);
  const groups = planMerges(houses, sections ? sectionPatterns(sections) : null);
  return { groups, summary: summarize(houses, groups, withDisputed) };
}

async function mergeGroup(db: Queryable, orgId: string, batchId: string, g: MergeGroup): Promise<number> {
  const into = await repo.houseState(db, g.into.id);
  if (!into) throw new Error(`Нет дома ${g.into.id}`);
  let anyActive = into.active;
  let tasks = 0;
  for (const f of g.from) {
    const from = await repo.houseState(db, f.id);
    if (!from) throw new Error(`Нет дома ${f.id}`);
    const links = await repo.moveLinks(db, f.id, g.into.id);
    const taskIds = await moveTasksHouse(db, f.id, g.into.id);
    const noticeIds = await moveNoticesHouse(db, f.id, g.into.id);
    await repo.setHouse(db, f.id, { active: false, serviceId: from.serviceId, mergedInto: g.into.id });
    await repo.saveMerge(db, orgId, {
      batchId, intoHouse: g.into.id, fromHouse: f.id, links, taskIds, noticeIds, fromActive: from.active,
      fromServiceId: from.serviceId, intoServiceBefore: into.serviceId, intoActiveBefore: into.active,
    }, REASON);
    anyActive ||= from.active;
    tasks += taskIds.length;
  }
  await repo.setHouse(db, g.into.id, { active: anyActive, serviceId: g.serviceId ?? into.serviceId, mergedInto: null });
  return tasks;
}

/**
 * Склеить группы одной транзакцией вызывающего. По умолчанию — только группы без спора
 * (разные участки, разные населённые пункты). keys ограничивает группы списком ключей «улица номер».
 */
export async function applyMerges(
  db: Queryable,
  orgId: string,
  opts: { withDisputed?: boolean; keys?: string[] } = {},
): Promise<{ batchId: string; groups: number; houses: number; tasks: number }> {
  const { groups } = await previewMerges(db);
  const chosen = groups.filter((g) => (opts.withDisputed || g.disputes.length === 0) && (!opts.keys || opts.keys.includes(g.key)));
  const batchId = randomUUID();
  let tasks = 0;
  for (const g of chosen) tasks += await mergeGroup(db, orgId, batchId, g);
  const houses = chosen.reduce((n, g) => n + g.from.length, 0);
  await record(db, {
    orgId, actorId: null, action: 'houses.merged', objectType: 'house_merge_batch', objectId: batchId,
    details: { groups: chosen.length, houses, tasks },
  });
  return { batchId, groups: chosen.length, houses, tasks };
}

/** Откат пакета склеек в обратном порядке: связи, задачи, оповещения, участок и активность домов — как было. */
export async function undoMerges(db: Queryable, orgId: string, batchId: string): Promise<{ houses: number; tasks: number }> {
  const merges = await repo.batchMerges(db, batchId);
  let tasks = 0;
  for (const m of merges) {
    await repo.restoreLinks(db, m.fromHouse, m.intoHouse, m.links);
    tasks += await restoreTasksHouse(db, m.taskIds, m.fromHouse, m.intoHouse);
    await restoreNoticesHouse(db, m.noticeIds, m.fromHouse, m.intoHouse);
    await repo.setHouse(db, m.fromHouse, { active: m.fromActive, serviceId: m.fromServiceId, mergedInto: null });
    await repo.setHouse(db, m.intoHouse, { active: m.intoActiveBefore, serviceId: m.intoServiceBefore, mergedInto: null });
    await repo.markUndone(db, m.id);
  }
  await record(db, {
    orgId, actorId: null, action: 'houses.merge_undone', objectType: 'house_merge_batch', objectId: batchId,
    details: { houses: merges.length, tasks },
  });
  return { houses: merges.length, tasks };
}
