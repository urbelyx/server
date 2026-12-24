// Повторная проверка по отчёту отключённого сотрудника: работу смотрит другой исполнитель, дальше — обычная приёмка.
import type { PoolClient } from 'pg';
import { conflict, forbidden } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { acceptedAs } from '../../services/index.ts';
import { insertNote } from '../repo/notes.ts';
import { updateReport } from '../repo/reports.ts';
import { acceptorsFor, mayRecheck } from './acceptors.ts';
import { assign } from './actions.ts';
import { noticeDanger } from './danger.ts';
import { log, photoCounts } from './report-flow.ts';
import { lockForReview } from './report-review.ts';
import { stopAsking } from './report-signals.ts';
import { stillOpen, viewOne } from './report-view.ts';
import { statusRu } from './rules.ts';

export interface RecheckInput {
  assigneeId: string;
  note?: string;
}

/** Отчёт и фото остаются, заявка открыта и у нового исполнителя. Аварийный сигнал это не закрывает. */
export async function recheck(db: PoolClient, me: Principal, id: string, input: RecheckInput) {
  const { task, report } = await lockForReview(db, me, id);
  // Цепочка берётся под блокировкой заявки: начальник вернулся, пока карточка была открыта, — решает он.
  const acceptors = await acceptorsFor(db, me, [task.serviceId]);
  if (!mayRecheck(me, { ...task, authorId: report.authorId }, acceptors)) throw forbidden();
  if (!report.authorOffAt) throw conflict('Повторную проверку назначают по отчёту отключённого сотрудника', 'author_working');
  if (input.assigneeId === report.authorId) throw conflict('Свою работу сотрудник не проверяет. Назначьте другого', 'own_work');
  if (!stillOpen(task)) throw conflict(`Заявка уже ${statusRu(task.status)}: проверять по ней нечего. Примите отчёт или отклоните`, 'bad_state');
  const note = input.note?.trim() || null;
  // До назначения: заявка, которая ждала проверки связи с отключением, с названной опасностью становится самостоятельной.
  const danger = await noticeDanger(db, task, { said: note });
  if (task.assigneeId !== input.assigneeId || task.status === 'new') await assign(db, me, task.id, input.assigneeId);
  const text = `Повторная проверка: прежний исполнитель сдал отчёт, но работа не принята.${note ? ` ${note}` : ''}`;
  await insertNote(db, { orgId: me.orgId, taskId: task.id, authorId: me.userId, kind: 'progress', text });
  await updateReport(db, id, { state: 'recheck', decidedBy: me.userId, decidedAt: new Date().toISOString(), decisionNote: note });
  await log(db, report, me.userId, 'recheck', {
    as: await acceptedAs(db, me, task.serviceId), assigneeId: input.assigneeId, serviceId: task.serviceId, ...(await photoCounts(db, report)), ...(danger ?? {}),
  });
  await stopAsking(db, 'report_confirm', id, 'recheck');
  await stopAsking(db, 'report_review', id, 'recheck');
  return viewOne(db, me, id);
}
