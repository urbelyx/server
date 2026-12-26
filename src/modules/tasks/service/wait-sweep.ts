// Утро дня возврата: ожидание кончается само. Здесь же страховка: заявку закрыли или началась авария, а ожидание осталось.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { absentNow } from '../../services/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { localTime } from '../../signals/index.ts';
import { emergencyActive, overdueWaits } from '../repo/emergency.ts';
import { organizationIds } from '../repo/escalation.ts';
import { getTask, type Task } from '../repo/tasks.ts';
import { endWait, markWaitOver, tryLockTask } from '../repo/waits.ts';
import { performersOf } from './performers.ts';
import { dropWaits, endedBy, noteEnd } from './wait-end.ts';

/** Ночью никого не будим; если ядро весь день стояло, день возврата обработаем следующим утром. */
const FROM = '08:00';
const TO = '21:00';

/** Сегодняшнее число организации, если уже утро; иначе null — дни возврата пока не смотрим. */
export async function returnDay(db: PoolClient, now: Date): Promise<string | null> {
  const { signalRules } = await getOrgSettings(db);
  const { date, time } = localTime(signalRules.workHours.timezone, now);
  return time >= FROM && time < TO ? date : null;
}

/** Исполнитель может вернуться к работе: он в этой службе, работает и не отсутствует. */
async function isBack(db: PoolClient, task: Task, now: Date): Promise<boolean> {
  if (!task.assigneeId || !(await performersOf(db, task.serviceId)).has(task.assigneeId)) return false;
  return !(await absentNow(db, [task.assigneeId], now.toISOString())).has(task.assigneeId);
}

async function finishOne(db: PoolClient, orgId: string, id: string, day: string | null, now: Date): Promise<number> {
  if (!(await tryLockTask(db, id))) return 0;
  const task = await getTask(db, id);
  if (!task?.wait) return 0;
  if (task.status !== 'assigned' && task.status !== 'in_progress') return Number(await endWait(db, id, endedBy(task, task) ?? 'moved', null));
  if (await emergencyActive(db, id)) {
    await dropWaits(db, orgId, [id]);
    return 1;
  }
  if (!day || task.wait.until > day || !(await endWait(db, id, 'expired', null))) return 0;
  const back = await isBack(db, task, now);
  // По этой записи уходит уведомление исполнителю, а нет его — руководителям (push/service/audience.ts); заявка ещё и просит человека.
  if (!back) await markWaitOver(db, id);
  await noteEnd(db, { orgId, taskId: id, actorId: null }, { endReason: 'expired', away: !back });
  return 1;
}

/** Раз в минуту по всем организациям. Безопасно с нескольких серверов: заявку занимает один, второй увидит, что ожидания уже нет. */
export async function runWaits(pool: pg.Pool, now = new Date()): Promise<number> {
  let ended = 0;
  for (const orgId of await organizationIds(pool)) {
    const { day, ids } = await withOrg(pool, orgId, async (db) => {
      const today = await returnDay(db, now);
      return { day: today, ids: await overdueWaits(db, today) };
    });
    for (const id of ids) ended += await withOrg(pool, orgId, (db) => finishOne(db, orgId, id, day, now));
  }
  return ended;
}
