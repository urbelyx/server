// Наш дом, работу делает другая организация (решение владельца 25.12.2026): заявка не закрывается и остаётся у службы.
// Организация отказалась или молчит — заявка у той же службы, «не взяли» и «просрочено» по ней всё это время идут как обычно.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { insertNote } from '../repo/notes.ts';
import { endPartnerWork, insertPartnerWork, type PartnerOutcome } from '../repo/partner-works.ts';
import * as repo from '../repo/tasks.ts';
import { bumpVersion } from '../repo/waits.ts';
import { ensure } from './access.ts';
import { lockVisible } from './actions.ts';
import { noticeDanger } from './danger.ts';
import { ensureNotWaiting } from './outage-link.ts';
import { statusRu } from './rules.ts';

const OPEN: repo.Task['status'][] = ['new', 'assigned', 'in_progress'];

export interface Given {
  partnerId: string;
  acceptedBy: string;
  acceptedAt: string;
  note: string | null;
}

/** Отдать работу. Право, договорённость и «возможную аварию» уже проверил referral.ts, строка заявки занята. */
export async function giveToPartner(db: PoolClient, me: Principal, task: repo.Task, g: Given): Promise<void> {
  if (!OPEN.includes(task.status)) throw conflict(`Задача ${statusRu(task.status)} — отдать другой организации нельзя`, 'bad_status');
  ensureNotWaiting(task);
  if (task.partnerWork) throw conflict(`По заявке уже работает ${task.partnerWork.partnerTitle}. Сначала отметьте, чем кончилось`, 'partner_works');
  // Об опасности сказали в заметке: работу отдаём, а людей всё равно зовём.
  const danger = g.note ? await noticeDanger(db, task, { said: g.note, source: 'staff' }) : null;
  const workId = await insertPartnerWork(db, { orgId: me.orgId, taskId: task.id, ...g, by: me.userId });
  await bumpVersion(db, task.id);
  // Кто принял — в карточке; в журнал имя чужого сотрудника не пишется.
  const details = { workId, partnerId: g.partnerId, ...(danger ?? {}) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.partner_work', objectType: 'task', objectId: task.id, details });
}

export interface PartnerWorkEnd {
  outcome: PartnerOutcome;
  note?: string;
  expectedVersion?: number;
}

/** Закончила, отказалась или не отвечает. Заявка открыта в любом случае: слова организации — ещё не принятая работа. */
export async function endWork(db: PoolClient, me: Principal, id: string, i: PartnerWorkEnd): Promise<repo.Task> {
  const task = await lockVisible(db, me, id, i.expectedVersion);
  ensure(me, 'tasks.resolve', task);
  const workId = await endPartnerWork(db, id, i.outcome, me.userId);
  if (!workId) throw conflict('По заявке другая организация уже не работает. Обновите карточку', 'no_partner_work');
  const note = i.note?.trim();
  const kept = note ? await insertNote(db, { orgId: me.orgId, taskId: id, authorId: me.userId, kind: 'progress', text: note }) : null;
  const danger = note ? await noticeDanger(db, task, { said: note, source: 'staff' }) : null;
  await bumpVersion(db, id);
  const details = { workId, outcome: i.outcome, ...(kept ? { noteId: kept.id } : {}), ...(danger ?? {}) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.partner_work_ended', objectType: 'task', objectId: id, details });
  return (await repo.getTask(db, id))!;
}
