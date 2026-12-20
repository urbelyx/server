import type { PoolClient } from 'pg';
import { badRequest } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { removeForSession, upsertDevice } from '../repo/devices.ts';

/** Устройство — только у входа сотрудника (у программ-подключений входа нет). */
function sessionOf(me: Principal): string {
  if (!me.sessionId) throw badRequest('Уведомления — только для входа сотрудника');
  return me.sessionId;
}

export async function register(db: PoolClient, me: Principal, body: { provider: 'fcm'; token: string }): Promise<void> {
  await upsertDevice(db, { orgId: me.orgId, personId: me.userId, sessionId: sessionOf(me), provider: body.provider, token: body.token });
}

export async function unregister(db: PoolClient, me: Principal): Promise<void> {
  await removeForSession(db, sessionOf(me));
}
