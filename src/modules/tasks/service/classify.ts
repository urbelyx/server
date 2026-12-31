import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Service } from '../../services/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { setClassification } from '../repo/classify.ts';
import * as repo from '../repo/tasks.ts';
import { allows, ensure, ensureDirect } from './access.ts';
import { closeOpen } from './handover-note.ts';
import { noticeDanger, openKinds } from './danger.ts';
import { rematch, waitsCheck } from './outage-move.ts';
import { notVisible } from './moved.ts';
import { deliveryOf } from './deliver.ts';
import { restartDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { joinAfterClassify, lockHousesForRecheck } from './emergency.ts';
import { placeFor, refuseArea, resolveService } from './insert.ts';
import { checkTriage } from './triage.ts';
import { dueAt, titleWithHint, type Delivery } from './rules.ts';

export interface DictionaryExtra {
  /** Уточнение темы оператора — заголовок станет «вид работ: уточнение». */
  hint?: string | null;
  /** Задача из прошлого: только учёт, без доставки, подъёма и «возможной аварии». */
  quiet?: boolean;
  /** Дом другой организации или неясно чей: задача остаётся у диспетчера с этой причиной. */
  attention?: string;
  /** Вид работ выбрал человек: опасный («Запах газа») открывает аварийный порядок. Массовый разбор словарём — нет. */
  byPerson?: boolean;
}

const QUIET: Delivery = { status: 'new', assigneeId: null, needsAttention: false, attentionReason: null, dispatch: false };

/** Вид работ, служба, срок от времени обращения и доставка по настройке службы (у «тихой» — без доставки). */
async function apply(
  db: PoolClient, orgId: string, actorId: string | null, task: repo.Task, wt: WorkType, service: Service, extra?: DictionaryExtra,
) {
  const d = extra?.quiet ? QUIET : await deliveryOf(db, service, extra?.attention);
  // Заголовок — по новому виду работ (уточнение от прежнего вида работ к новому не относится).
  const title = titleWithHint(wt.title, extra?.hint);
  const danger = extra?.byPerson && !extra.quiet ? await noticeDanger(db, task, { title }) : null;
  await setClassification(db, task.id, {
    workTypeId: wt.id, serviceId: service.id, dueAt: dueAt(new Date(task.receivedAt), wt.dueMinutes), ...d,
    title, quiet: extra?.quiet ?? false,
  });
  if (service.id !== task.serviceId) await closeOpen(db, { orgId, userId: actorId }, task.id);
  const dispatch = d.dispatch && !danger;
  const details = {
    ...(danger ?? {}), from: task.workTypeId, to: wt.id, fromServiceId: task.serviceId, serviceId: service.id,
    assigneeId: d.assigneeId, quiet: extra?.quiet ?? false, ...(dispatch ? { dispatch } : {}),
  };
  await record(db, { orgId, actorId, action: 'tasks.classify', objectType: 'task', objectId: task.id, details });
  // Заявка могла только что перестать быть «тихой»: идёт ли по ней авария, видно по новому состоянию.
  await restartDispatch(db, orgId, actorId, task.id, dispatch && !isUrgent((await repo.getTask(db, task.id))!));
}

/**
 * Указать вид работ и службу задачи, которая ещё в очереди (обычно — тема не распознана).
 * Право tasks.assign нужно и над прежней, и над новой службой.
 */
export async function classify(
  db: PoolClient,
  me: Principal,
  id: string,
  input: { workTypeId: string; serviceId?: string; expectedVersion?: number },
): Promise<repo.Task> {
  // Дом занимается раньше задачи — в том же порядке, что у нового обращения, иначе они ждали бы друг друга.
  await lockHousesForRecheck(db, [(await repo.getTask(db, id))?.address.houseId ?? null]);
  const task = await repo.getTaskForUpdate(db, id);
  if (!task || !allows(me, 'tasks.view', task)) throw await notVisible(db, me, task);
  if (input.expectedVersion !== undefined && input.expectedVersion !== task.version) {
    throw conflict('Задачу уже изменили, пока вы её смотрели. Обновите карточку и повторите', 'stale_version');
  }
  ensure(me, 'tasks.assign', task);
  checkTriage(me, task);
  if (task.status !== 'new') throw conflict('Вид работ меняется только у задачи в очереди', 'bad_status');
  const wt = await getWorkType(db, input.workTypeId);
  if (!wt) throw badRequest('Вид работ не найден');
  const { service, attention } = await placeFor(db, wt, input.serviceId, task.address.houseId);
  ensureDirect(me, task.serviceId, service.id);
  if (input.serviceId) await refuseArea(db, service, task.address.houseId, wt.id);
  // «Тихая» задача из прошлого остаётся тихой: иначе срок от старой даты сразу поднял бы её к начальству.
  await apply(db, me.orgId, me.userId, task, wt, service, task.quiet ? { quiet: true } : { attention: waitsCheck(task) ? task.attentionReason! : attention, byPerson: true });
  if (waitsCheck(task)) {
    // Новый вид работ — новые слова о беде: связь с отключением проверяется заново и до решения диспетчера исполнителя нет.
    const now = (await repo.getTask(db, id))!;
    await rematch(db, me, now, now.address, now.description);
  } else if (task.address.houseId && !task.quiet) await joinAfterClassify(db, me, { id: task.id, houseId: task.address.houseId });
  return (await repo.getTask(db, id))!;
}

/**
 * То же по словарю тем (без человека): только задача в очереди с нераспознанной темой.
 * Возвращает true, если вид работ указан.
 */
export interface DictionaryResult {
  applied: boolean;
  /** Группа «возможной аварии», из которой задача вышла, став тихой. */
  leftGroup: string | null;
}

/**
 * То же по словарю тем (без человека): только задача в очереди с нераспознанной темой. Ждущую проверки связи с отключением
 * словарь не трогает: её решает диспетчер.
 */
export async function classifyByDictionary(
  db: PoolClient,
  orgId: string,
  actorId: string,
  taskId: string,
  workTypeId: string,
  serviceId: string | null,
  extra: DictionaryExtra = {},
): Promise<DictionaryResult> {
  const none = { applied: false, leftGroup: null };
  const task = await repo.getTaskForUpdate(db, taskId);
  if (!task || task.status !== 'new' || task.workTypeId !== null || waitsCheck(task)) return none;
  const wt = await getWorkType(db, workTypeId);
  if (!wt) return none;
  // Тревогу снимает человек: заявка с незаконченной опасностью или из подтверждённой аварии записью «из прошлого» не становится.
  const quiet = Boolean(extra.quiet) && !task.emergencyConfirmed && !(await openKinds(db, taskId)).length;
  await apply(db, orgId, actorId, task, wt, await resolveService(db, serviceId ?? wt.serviceId), { ...extra, quiet });
  return { applied: true, leftGroup: quiet ? task.emergencyGroup : null };
}
