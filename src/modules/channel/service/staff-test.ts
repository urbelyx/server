// «Проверить MAX» у сотрудника: бот пишет ему проверочное сообщение в его MAX (people.manage). Сотрудник, не житель.
import type { PoolClient } from 'pg';
import { brandName } from '../../../brand.ts';
import { HttpError, notFound } from '../../../http/errors.ts';
import { markMessengerTested, staffChat } from '../../auth/index.ts';
import { record } from '../../journal/index.ts';
import { manageable } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { enqueue } from '../repo/outbox.ts';

export async function testStaffMessenger(db: PoolClient, me: Principal, personId: string, channel: 'max') {
  await manageable(db, me, personId);
  const chat = await staffChat(db, personId, channel);
  if (chat === null) throw notFound();
  if (!chat) throw new HttpError(409, 'messenger_relink_required', 'MAX связан до обновления — пусть сотрудник свяжет MAX заново в профиле');
  await enqueue(db, me.orgId, channel, chat, [{ text: `Проверка связи из программы «${brandName()}» от «${me.name}». Отвечать не нужно`, buttons: [] }]);
  await markMessengerTested(db, personId, channel);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.messenger_tested', objectType: 'person', objectId: personId, details: { channel } });
  return { queued: true };
}
