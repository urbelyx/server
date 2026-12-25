// Запись звонка программа принять не смогла, а агент её второй раз не пришлёт: об этом узнаёт диспетчер. К заявке — пометка
// «сверьте с записью», о новом звонке — короткая заявка. Из слов записи берётся всё, что читается: опасность зовёт людей и отсюда.
import type { PoolClient } from 'pg';
import { newDangers, worseForHouse } from '../../hazard/index.ts';
import { record } from '../../journal/index.ts';
import { markMismatch, refusedBefore } from '../repo/attention.ts';
import * as repo from '../repo/tasks.ts';
import { continuedText, print, saidBefore } from './call-text.ts';
import { noticeDanger } from './danger.ts';
import { joinAfterClassify, lockHousesForRecheck } from './emergency.ts';
import { insertPlanned, resolveService } from './insert.ts';
import { keepWhole } from './long-text.ts';
import { isOver, lastContinuation } from './report-danger.ts';
import { dueAt } from './rules.ts';

const DAY_MIN = 24 * 60;

/** Что удалось прочитать; чего нет или не годится — null. */
export interface RefusedCall {
  sourceId: string;
  externalId: string;
  receivedAt: string;
  topic: string | null;
  text: string | null;
  address: string | null;
  houseId: string | null;
  entrance: string | null;
  phone: string | null;
  /** Работу внешняя система уже закончила или отменила. */
  over: boolean;
  /** По адресу во время звонка действовало отключение названного ресурса: на проверку диспетчеру, как у принятой записи. */
  outage: { id: string; overdue: boolean } | null;
}

interface By {
  orgId: string;
  actorId: string;
}

async function shortTask(db: PoolClient, by: By, c: RefusedCall, closed: repo.Task | null): Promise<string> {
  const now = new Date();
  const intro = `Программа не приняла запись звонка № ${c.externalId}. Откройте её в учётной системе и дополните заявку.`;
  const outage = closed ? null : c.outage;
  const text = [intro, c.topic && `Тема: ${c.topic}`, c.text].filter(Boolean).join('\n');
  return insertPlanned(db, by.orgId, by.actorId, {
    workTypeId: null, service: await resolveService(db, null), title: 'Непринятый звонок', description: closed ? continuedText(closed.number, text) : text,
    address: c.address ? { text: c.address, houseId: c.houseId, entrance: c.entrance } : (closed?.address ?? { text: 'Адрес в записи звонка' }), applicantPhone: c.phone ?? closed?.applicantPhone ?? null,
    source: { kind: 'call', externalId: closed ? `${c.sourceId}#${closed.number}-${now.getTime()}` : c.sourceId },
    dueAt: dueAt(now, DAY_MIN), receivedAt: closed ? now.toISOString() : c.receivedAt, externalDueAt: null, originalTopic: c.topic,
    outage: outage && { id: outage.id, link: 'check' }, attention: outage ? (outage.overdue ? 'outage_overdue' : 'outage_check') : 'unknown_topic',
  });
}

/** Заявка открыта: пометка, непринятые слова в ходе заявки и тревога, если в них новая опасность. Ту же запись отвергли снова — ничего. */
async function markOpen(db: PoolClient, by: By, task: repo.Task, c: RefusedCall): Promise<void> {
  const said = [c.topic && c.topic !== task.originalTopic ? `Тема: ${c.topic}` : null, c.address, c.text].filter(Boolean).join('\n');
  const refusedText = print(said);
  if (await refusedBefore(db, task.id, refusedText)) return;
  const before = await saidBefore(db, task);
  const danger = c.text ? await noticeDanger(db, task, { description: c.text, before, source: 'call' }) : null;
  await markMismatch(db, task.id);
  await keepWhole(db, task, 'Программа не приняла исправленную запись звонка, сверьте заявку с ней', said || 'прочитать её не удалось');
  await record(db, { ...by, action: 'tasks.edit', objectType: 'task', objectId: task.id, details: { changes: [], refusedText, ...(danger ?? {}) } });
  const { houseId } = task.address;
  if (danger && houseId) await joinAfterClassify(db, { orgId: by.orgId, userId: by.actorId }, { id: task.id, houseId, worse: worseForHouse(c.text, [task.description, before]) });
}

/** Возвращает заявку, у которой теперь эта запись. taskId — заявка, уже связанная с ней. */
export async function callRefused(db: PoolClient, by: By, c: RefusedCall, taskId: string | null): Promise<string> {
  if (!taskId) return shortTask(db, by, c, null);
  await lockHousesForRecheck(db, [(await repo.getTask(db, taskId))?.address.houseId ?? null]);
  const task = (await repo.getTaskForUpdate(db, taskId))!;
  if (task.quiet) return taskId;
  if (!isOver(task)) {
    await markOpen(db, by, task, c);
    return taskId;
  }
  // Закрытую заявку исправление касается, только если в нём новая опасность, — как у принятой записи.
  const next = await lastContinuation(db, taskId);
  if (next && !isOver(next)) await markOpen(db, by, next, c);
  else if (!c.over && newDangers([task.description, await saidBefore(db, task), next && (await saidBefore(db, next))], c.text).length) {
    const details = { changes: [], continuedAs: await shortTask(db, by, c, task) };
    await record(db, { ...by, action: 'tasks.edit', objectType: 'task', objectId: taskId, details });
  }
  return taskId;
}
