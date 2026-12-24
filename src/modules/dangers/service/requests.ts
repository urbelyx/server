import type { PoolClient } from 'pg';
import { addReport, endDangers, insertDanger, touch, type News } from '../repo/dangers.ts';
import { mergeInto } from '../repo/joined.ts';
import { leaveRequests, plainOf, requestsOf } from '../repo/requests.ts';

const FOLDED = 'Обращения одного дома: общий счёт';
const NAMED = 'Обращений без названной опасности не осталось';
const NOT_PLAIN = 'В заявке назвали опасность или у неё другой дом';

/**
 * Обращений по дому набралось много (или пришло ещё одно): заявки без названной опасности — одна общая запись аварии group.
 * news — что сообщить о прибавке; сама новая запись зовёт всех. Молча (null) — подтверждённая авария, о ней и так знают.
 * Возвращает номер записи; null — её нет.
 */
export async function countRequests(db: PoolClient, orgId: string, group: string, taskIds: string[], news: News | null): Promise<string | null> {
  const [into, ...rest] = await requestsOf(db, group);
  for (const id of rest) await mergeInto(db, id, into!, null, FOLDED);
  const plain = await plainOf(db, taskIds);
  if (!plain.length) return into ?? null;
  if (!into) {
    // У подтверждённой аварии свои опасности: простое обращение к ней только присоединяется.
    if (!news) return null;
    return (await insertDanger(db, { orgId, kind: 'requests', news: 'alert', reports: plain.map((taskId) => ({ taskId, source: 'system' as const })) })).id;
  }
  for (const taskId of plain) await addReport(db, orgId, into, taskId, 'system');
  // Счёт обращений сам по себе ответа не требует: проверяют его обычным порядком.
  if (news) await touch(db, [into], news, false);
  return into;
}

/** За заявкой из домового чата стоит больше жителей: счёт вырос, о чём узнает принявший. */
export async function moreRequests(db: PoolClient, group: string): Promise<void> {
  await touch(db, await requestsOf(db, group), 'repeat', false);
}

/** В заявке назвали опасность, она ушла к другому дому или её отменили: в счёт «много обращений» она больше не входит. */
export async function notPlain(db: PoolClient, taskId: string, basis = NOT_PLAIN): Promise<void> {
  await endDangers(db, await leaveRequests(db, taskId, basis), { how: 'closed', by: null, basis: NAMED });
}

/** Группу обращений распустили: счёта больше нет. */
export async function noRequests(db: PoolClient, group: string, basis: string): Promise<void> {
  await endDangers(db, await requestsOf(db, group), { how: 'closed', by: null, basis });
}
