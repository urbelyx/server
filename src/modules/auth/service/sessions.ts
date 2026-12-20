import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as repo from '../repo/security.ts';
import { revokeAllSessions } from '../repo/sessions.ts';

interface Actor {
  orgId: string;
  userId: string;
  sessionId: string | null;
}

/** Действующие входы человека; отмечен тот, с которого спрашивают. */
export async function sessionsOf(db: PoolClient, personId: string, currentId: string | null) {
  const rows = await repo.liveSessionsOf(db, personId);
  return { items: rows.map((r) => ({ ...r, current: r.id === currentId })) };
}

/** Завершить один вход человека (свой — с другого устройства; чужой — права проверяет вызывающий). */
export async function endSession(db: PoolClient, me: Actor, personId: string, sessionId: string): Promise<void> {
  if (!(await repo.revokeOwned(db, personId, sessionId))) throw notFound();
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.session_ended', objectType: 'person', objectId: personId, details: { sessionId } });
}

/** Завершить все входы человека (потерян телефон). Пароль не меняется. */
export async function endAllSessions(db: PoolClient, me: Actor, personId: string): Promise<void> {
  await revokeAllSessions(db, personId, null);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.sessions_ended', objectType: 'person', objectId: personId, details: {} });
}

export const loginsOf = (db: PoolClient, personId: string, limit: number) =>
  repo.loginEvents(db, personId, limit).then((items) => ({ items }));

/** Отметить запрос входа (адрес, время) — вызывается при каждом запросе, пишет не чаще раза в 5 минут. */
export const touch = (db: PoolClient, sessionId: string, ip: string | null) => repo.touchSession(db, sessionId, ip);

/** Фоновая чистка адресов старше 30 дней по всем организациям. */
export async function runAuthCleanup(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(`select id from core.organizations order by id`);
  for (const { id } of rows) await withOrg(pool, id, (db) => repo.forgetOldAddresses(db));
}
