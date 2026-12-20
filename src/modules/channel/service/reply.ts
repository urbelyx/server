// Ответ жителю из карточки задачи (галочка организации residentReplies, по умолчанию выключена).
// Только задачам из чата MAX: текст уходит в очередь бота в тот же чат, с номером заявки жителя. Пишется в журнал.
import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { taskForAction } from '../../tasks/index.ts';
import { linkOf } from '../repo/links.ts';
import { enqueue } from '../repo/outbox.ts';

export async function replyToResident(db: PoolClient, me: Principal, taskId: string, raw: string) {
  const task = await taskForAction(db, me, taskId, 'tasks.assign');
  const text = raw.trim();
  if (!text) throw badRequest('Пустой ответ');
  if (!(await getOrgSettings(db)).residentReplies) throw conflict('Ответ жителю в организации выключен', 'resident_replies_disabled');
  const link = await linkOf(db, task.id);
  if (!link) throw conflict('Заявка пришла не из чата — ответить жителю здесь нельзя', 'no_resident_chat');
  await enqueue(db, me.orgId, link.channel, link.chatId, [{ text: `По заявке № ${link.number}: ${text}`, buttons: [] }]);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.resident_reply', objectType: 'task', objectId: task.id, details: { length: text.length } });
  return { queued: true };
}
