// Диспетчер подтверждает связь обращений с отключением — по одному или сразу нескольких.
import type { PoolClient } from 'pg';
import { HttpError } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { linkToOutage } from '../../tasks/index.ts';
import { addHistory } from '../repo/list.ts';
import type { OutageFull } from '../repo/outages.ts';
import { fitOf, startOf } from './places.ts';
import { badState, journal, lockOutage } from './register.ts';

/** Относится ли обращение к отключению: дом в списке, время — внутри. Подъезд при этом не сверяем: решает человек. */
function covers(o: OutageFull, houseId: string | null, receivedAt: string): boolean {
  const at = new Date(receivedAt);
  return houseId !== null && startOf(o) <= at && fitOf(o.places, houseId, null, at) !== null;
}

export interface LinkResult {
  taskId: string;
  linked: boolean;
  code?: string;
  message?: string;
}

export async function linkTasks(db: PoolClient, me: Principal, id: string, taskIds: string[]): Promise<{ items: LinkResult[] }> {
  const o = await lockOutage(db, me, id);
  if (o.state !== 'confirmed' && o.state !== 'finished') throw badState(o);
  const results = new Map<string, LinkResult>();
  // Один порядок блокировок: два диспетчера с пересекающимися списками не ждут друг друга.
  for (const taskId of [...taskIds].sort()) {
    try {
      await linkToOutage(db, me, taskId, id, (houseId, receivedAt) => covers(o, houseId, receivedAt));
      results.set(taskId, { taskId, linked: true });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      results.set(taskId, { taskId, linked: false, code: e.code, message: e.message });
    }
  }
  const linked = [...results.values()].filter((r) => r.linked).length;
  if (linked) {
    await addHistory(db, me.orgId, id, me.userId, 'tasks_linked', { note: `Обращений: ${linked}` });
    await journal(db, me, id, 'tasks_linked', { count: linked });
  }
  return { items: taskIds.map((t) => results.get(t)!) };
}
