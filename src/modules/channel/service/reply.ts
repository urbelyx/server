// Ответ жителю из карточки задачи (галочка организации residentReplies, по умолчанию выключена).
// Только задачам из чата MAX: текст уходит в очередь бота в тот же чат, с номером заявки жителя. Пишется в журнал.
import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { setResidentWaiting, taskForAction } from '../../tasks/index.ts';
import { expectAnswer } from '../repo/dialogs.ts';
import { insertMessage } from '../repo/messages.ts';
import { linkOf } from '../repo/links.ts';
import { enqueue } from '../repo/outbox.ts';
import { btn } from './replies.ts';
import { ASK_MS } from './talk.ts';

export async function replyToResident(db: PoolClient, me: Principal, taskId: string, raw: string) {
  const task = await taskForAction(db, me, taskId, 'tasks.assign');
  const text = raw.trim();
  if (!text) throw badRequest('Пустой ответ');
  if (!(await getOrgSettings(db)).residentReplies) throw conflict('Ответ жителю в организации выключен', 'resident_replies_disabled');
  const link = await linkOf(db, task.id);
  if (!link) throw conflict('Заявка пришла не из чата — ответить жителю здесь нельзя', 'no_resident_chat');
  const open = task.status !== 'closed' && task.status !== 'cancelled';
  // Сначала диалог, потом задача — тот же порядок блокировок, что при разборе сообщений жителя.
  if (open) await expectAnswer(db, link.channel, link.chatId, { number: link.number, until: new Date(Date.now() + ASK_MS).toISOString() });
  await insertMessage(db, { orgId: me.orgId, taskId: task.id, side: 'staff', text: text.slice(0, 2000), authorId: me.userId });
  await setResidentWaiting(db, task.id, false);
  const buttons = open ? [[btn('Ответить', `add:${link.number}`)]] : [];
  await enqueue(db, me.orgId, link.channel, link.chatId, [{ text: `По заявке № ${link.number}: ${text}`, buttons }], task.id);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.resident_reply', objectType: 'task', objectId: task.id, details: { length: text.length } });
  return { queued: true };
}
