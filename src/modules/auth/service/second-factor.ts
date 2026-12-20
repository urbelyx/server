import type { PoolClient } from 'pg';
import type { Queryable } from '../../../db/pool.ts';
import { conflict, HttpError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import * as repo from '../repo/second-factor.ts';
import { newSecret, openSecret, otpauthUri, sealSecret, verifyCode } from './totp.ts';

interface Actor {
  orgId: string;
  userId: string;
}

const ISSUER = 'Urbelyx';
const invalidCode = () => new HttpError(400, 'invalid_code', 'Код не подходит. Проверьте время на телефоне и введите новый код');

/** Обязателен ли второй шаг для этих ролей по настройке организации. */
export async function requiredFor(db: Queryable, roles: string[]): Promise<boolean> {
  const required = (await getOrgSettings(db)).secondFactorRoles;
  return roles.some((r) => required.includes(r));
}

/** Должен подключить второй шаг, прежде чем работать: обязателен для роли, а не подключён. */
export async function mustSetUp(db: Queryable, personId: string, roles: string[]): Promise<boolean> {
  if (!(await requiredFor(db, roles))) return false;
  const row = await repo.secondFactorOf(db, personId);
  return row !== null && row.enabledAt === null;
}

export async function stateOf(db: Queryable, personId: string, roles: string[]) {
  const row = await repo.secondFactorOf(db, personId);
  return { enabled: Boolean(row?.enabledAt), required: await requiredFor(db, roles) };
}

export async function startSetup(db: PoolClient, me: Actor) {
  const row = await repo.secondFactorOf(db, me.userId);
  if (!row) throw conflict('У вас нет входа по логину', 'no_login');
  if (row.enabledAt) throw conflict('Второй шаг уже подключён', 'already_enabled');
  const { rows } = await db.query<{ login: string }>(`select login from auth.credentials where person_id = $1`, [me.userId]);
  const secret = newSecret();
  await repo.setPendingSecret(db, me.userId, sealSecret(secret));
  return { secret, uri: otpauthUri(secret, rows[0]!.login, ISSUER) };
}

export async function confirmSetup(db: PoolClient, me: Actor, code: string): Promise<void> {
  const row = await repo.secondFactorOf(db, me.userId);
  if (!row?.secret || row.enabledAt) throw conflict('Сначала начните подключение', 'setup_not_started');
  const step = verifyCode(openSecret(row.secret), code, null);
  if (step === null) throw invalidCode();
  await repo.enable(db, me.userId, step);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.second_factor_enabled', objectType: 'person', objectId: me.userId, details: {} });
}

export async function disableOwn(db: PoolClient, me: Actor & { roles: string[] }, code: string): Promise<void> {
  const row = await repo.secondFactorOf(db, me.userId);
  if (!row?.secret || !row.enabledAt) throw conflict('Второй шаг не подключён', 'not_enabled');
  if (await requiredFor(db, me.roles)) throw conflict('Для вашей роли второй шаг обязателен', 'second_factor_required_for_role');
  if (verifyCode(openSecret(row.secret), code, row.lastStep) === null) throw invalidCode();
  await repo.clear(db, me.userId);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.second_factor_disabled', objectType: 'person', objectId: me.userId, details: {} });
}

/** Сброс сотруднику (потерян телефон). Права на сотрудника проверяет модуль people. */
export async function resetFor(db: PoolClient, me: Actor, personId: string): Promise<void> {
  if (!(await repo.clear(db, personId))) throw notFound();
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.second_factor_reset', objectType: 'person', objectId: personId, details: {} });
}

export type CodeCheck = 'ok' | 'missing' | 'wrong' | 'off';

/** Проверка кода при входе. off — второй шаг не подключён. Принятый код второй раз не пройдёт. */
export async function checkAtLogin(db: Queryable, personId: string, code: string | undefined): Promise<CodeCheck> {
  const row = await repo.secondFactorOf(db, personId);
  if (!row?.secret || !row.enabledAt) return 'off';
  if (!code) return 'missing';
  const step = verifyCode(openSecret(row.secret), code, row.lastStep);
  if (step === null) return 'wrong';
  await repo.markUsed(db, personId, step);
  return 'ok';
}
