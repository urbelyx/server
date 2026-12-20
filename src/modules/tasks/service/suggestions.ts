// Подсказки помощника (галочка организации aiSuggestions, по умолчанию выключена). Как в старой системе:
// помощник предлагает сменить вид работ задачи в очереди, человек отвечает «Да» (меняется от его имени) или «Нет»
// (такая подсказка больше не появится). Помощник ничего не меняет сам.
import type { PoolClient } from 'pg';
import { badRequest, conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/suggestions.ts';
import { getTask } from '../repo/tasks.ts';
import { allows, ensure } from './access.ts';
import { notVisible } from './moved.ts';
import { classify } from './classify.ts';

const view = (r: repo.SuggestionRow) => ({
  id: r.id, taskId: r.taskId, taskNumber: r.taskNumber, kind: r.kind,
  title: 'Подсказка помощника',
  text: r.fromTitle ? `Сменить вид работ «${r.fromTitle}» на «${r.toTitle}»?` : `Указать вид работ «${r.toTitle}»?`,
  reason: r.reason, acceptLabel: 'Да', rejectLabel: 'Нет', createdAt: new Date(r.createdAt).toISOString(),
});

const enabled = async (db: PoolClient) => (await getOrgSettings(db)).aiSuggestions;

export async function listOpen(db: PoolClient, me: Principal, taskId: string | null = null) {
  if (taskId) {
    const task = await getTask(db, taskId);
    if (!task || !allows(me, 'tasks.view', task)) throw await notVisible(db, me, task);
  }
  if (!(await enabled(db))) return { items: [] };
  const rows = await repo.openSuggestions(db, taskId);
  return { items: rows.filter((r) => allows(me, 'tasks.assign', r)).map(view) };
}

/** Помощник предлагает. Задача только в очереди; вид работ уже такой — ничего не создаётся. */
export async function propose(db: PoolClient, me: Principal, input: { taskId: string; workTypeId: string; reason?: string }) {
  if (!(await enabled(db))) throw conflict('Подсказки помощника в организации выключены', 'ai_suggestions_disabled');
  const task = await getTask(db, input.taskId);
  if (!task) throw notFound();
  if (!(await getWorkType(db, input.workTypeId))) throw badRequest('Вид работ не найден');
  if (task.status !== 'new' || task.workTypeId === input.workTypeId) return { created: false };
  const id = await repo.insertSuggestion(db, {
    orgId: me.orgId, taskId: task.id, workTypeId: input.workTypeId, fromWorkTypeId: task.workTypeId, reason: input.reason?.trim() || null, by: me.userId,
  });
  if (!id) return { created: false };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.ai_suggested', objectType: 'task', objectId: task.id, details: { suggestionId: id, workTypeId: input.workTypeId } });
  return { created: true, id };
}

export async function decide(db: PoolClient, me: Principal, id: string, decision: 'accept' | 'reject') {
  const s = await repo.suggestionForUpdate(db, id);
  if (!s || !allows(me, 'tasks.view', s)) throw notFound();
  ensure(me, 'tasks.assign', s);
  if (s.status !== 'proposed') throw conflict('На подсказку уже ответили', 'already_decided');
  if (!(await enabled(db))) throw conflict('Подсказки помощника в организации выключены', 'ai_suggestions_disabled');
  const stale = s.taskStatus !== 'new' || s.currentWorkTypeId !== s.fromWorkTypeId;
  const status = stale ? 'outdated' : decision === 'accept' ? 'accepted' : 'rejected';
  if (status === 'accepted') await classify(db, me, s.taskId, { workTypeId: s.workTypeId });
  await repo.closeSuggestion(db, s.id, status, me.userId);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.ai_decided', objectType: 'task', objectId: s.taskId, details: { suggestionId: s.id, status } });
  return { status };
}
