import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { loadContract } from '../../../contract/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { personByLogin, setCredentials } from '../../auth/index.ts';
import { record } from '../../journal/index.ts';
import { insertPerson, setMemberships } from '../../people/index.ts';
import type { Position } from '../../rights/index.ts';
import { listServices } from '../../services/index.ts';

export interface AddPersonInput {
  orgId: string;
  name: string;
  login: string;
  roles: string[];
  /** Название службы (точно как в списке служб) и должность в ней. */
  service?: { title: string; position: Position };
}

export interface AddPersonResult {
  personId: string;
  serviceId: string | null;
  login: string;
  temporaryPassword: string;
}

const LOGIN = /^[a-z0-9._-]{3,100}$/;
const POSITIONS: Position[] = ['worker', 'master', 'chief'];

/**
 * Сотрудник в существующей организации с временным паролем (сменит при первом входе) — для первого
 * наполнения и проверок с сервера, когда ещё никто не может войти администратором. Одна транзакция.
 */
export async function addPerson(pool: pg.Pool, input: AddPersonInput): Promise<AddPersonResult> {
  if (!LOGIN.test(input.login)) throw new Error('Логин: строчная латиница, цифры, точка, _ и -, от 3 знаков');
  if (input.name.trim().length < 1 || input.name.trim().length > 200) throw new Error('Имя: от 1 до 200 знаков');
  const known = loadContract().roles.map((r) => r.code).filter((c) => c !== 'agent' && c !== 'messenger' && c !== 'assistant');
  if (input.roles.length === 0 || input.roles.some((r) => !known.includes(r))) throw new Error(`Роли из списка: ${known.join(', ')}`);
  if (input.service && !POSITIONS.includes(input.service.position)) throw new Error(`Должность: ${POSITIONS.join(', ')}`);
  const temporaryPassword = randomBytes(12).toString('base64url');
  return withOrg(pool, input.orgId, async (db) => {
    let serviceId: string | null = null;
    if (input.service) {
      const found = (await listServices(db, null)).filter((s) => s.title === input.service!.title);
      if (found.length !== 1) throw new Error(`Служба «${input.service.title}» не найдена или не одна`);
      serviceId = found[0]!.id;
    }
    const personId = await insertPerson(db, input.orgId, { name: input.name.trim(), roles: input.roles });
    if (serviceId) await setMemberships(db, input.orgId, personId, [{ serviceId, position: input.service!.position }]);
    await setCredentials(db, { orgId: input.orgId, userId: personId, sessionId: null }, personId, input.login, temporaryPassword);
    await record(db, { orgId: input.orgId, actorId: null, action: 'people.created', objectType: 'person', objectId: personId, details: { serviceId, roles: input.roles } });
    return { personId, serviceId, login: input.login, temporaryPassword };
  });
}

/** Новый временный пароль по логину (старый и все входы сотрудника перестают действовать). */
export async function resetPassword(pool: pg.Pool, orgId: string, login: string): Promise<{ personId: string; temporaryPassword: string }> {
  const temporaryPassword = randomBytes(12).toString('base64url');
  return withOrg(pool, orgId, async (db) => {
    const owner = await personByLogin(db, login);
    if (!owner || owner.orgId !== orgId) throw new Error('Логин в этой организации не найден');
    await setCredentials(db, { orgId, userId: owner.personId, sessionId: null }, owner.personId, login, temporaryPassword);
    return { personId: owner.personId, temporaryPassword };
  });
}
