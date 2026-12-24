// Диспетчер подтверждает связь обращений с отключением — по одному или сразу нескольких.
import type { PoolClient } from 'pg';
import { badRequest, conflict, HttpError } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { claimOf, ensureNoDangerSaid, linkToOutage } from '../../tasks/index.ts';
import { addHistory } from '../repo/list.ts';
import { badState, journal, lockOutage } from './register.ts';
import { verify } from './verify.ts';

export interface LinkResult {
  taskId: string;
  linked: boolean;
  code?: string;
  message?: string;
}

/**
 * Неподходящие пропускаются, у каждого — код и причина. note — почему диспетчер считает неоднозначное обращение вызванным
 * отключением: только для одного обращения, хранится в истории отключения (в общий журнал текст не пишется).
 */
export async function linkTasks(db: PoolClient, me: Principal, id: string, taskIds: string[], given?: string, version?: number): Promise<{ items: LinkResult[] }> {
  const note = given?.trim() || null;
  const ids = [...new Set(taskIds)].sort();
  if ((note || version !== undefined) && ids.length > 1) throw badRequest('Причину указывают для каждого обращения отдельно');
  // Причину пишут о том, что видели: без версии новое сообщение жителя осталось бы незамеченным.
  if (note && version === undefined) throw badRequest('Вместе с причиной нужна версия заявки');
  const o = await lockOutage(db, me, id);
  if (o.state !== 'confirmed' && o.state !== 'finished') throw badState(o);
  const results = new Map<string, LinkResult>();
  const reasons: string[] = [];
  let linked = 0;
  // Один порядок блокировок: два диспетчера с пересекающимися списками не ждут друг друга.
  for (const taskId of ids) {
    try {
      const done = await linkToOutage(db, me, taskId, { outageId: id, version }, async (task) => {
        const refusal = await verify(db, o, await claimOf(db, task));
        if (refusal && !(refusal.code === 'reason_needed' && note)) throw conflict(refusal.message, refusal.code);
        // Опасность, названная только в причине, иначе закрылась бы вместе с заявкой.
        await ensureNoDangerSaid(db, task, note);
        if (note) reasons.push(`№${task.number}: ${note}`);
        return refusal !== null;
      });
      if (done) linked += 1;
      results.set(taskId, { taskId, linked: true });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      results.set(taskId, { taskId, linked: false, code: e.code, message: e.message });
    }
  }
  if (linked) {
    await addHistory(db, me.orgId, id, me.userId, 'tasks_linked', { note: reasons[0] ?? `Обращений: ${linked}` });
    await journal(db, me, id, 'tasks_linked', { count: linked });
  }
  return { items: taskIds.map((t) => results.get(t)!) };
}
