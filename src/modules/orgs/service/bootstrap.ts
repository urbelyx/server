import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { setCredentials } from '../../auth/index.ts';
import { record } from '../../journal/index.ts';
import { insertPerson } from '../../people/index.ts';
import { insertService, type DeliveryMode } from '../../services/index.ts';
import { insertOrganization } from '../repo/orgs.ts';

export interface BootstrapInput {
  name: string;
  adminName: string;
  adminLogin: string;
  serviceTitle?: string;
  deliveryMode?: DeliveryMode;
}

export interface BootstrapResult {
  orgId: string;
  adminId: string;
  serviceId: string;
  login: string;
  temporaryPassword: string;
}

const LOGIN = /^[a-z0-9._-]{3,100}$/;
const MODES: DeliveryMode[] = ['on_duty', 'via_master', 'manual'];

function check(input: BootstrapInput): void {
  const len = (s: string) => s.trim().length >= 1 && s.trim().length <= 200;
  if (!len(input.name)) throw new Error('Название организации: от 1 до 200 знаков');
  if (!len(input.adminName)) throw new Error('Имя администратора: от 1 до 200 знаков');
  if (!LOGIN.test(input.adminLogin)) throw new Error('Логин: строчная латиница, цифры, точка, _ и -, от 3 знаков');
  if (input.serviceTitle !== undefined && !len(input.serviceTitle)) throw new Error('Название службы: от 1 до 200 знаков');
  if (input.deliveryMode && !MODES.includes(input.deliveryMode)) throw new Error(`Порядок доставки: ${MODES.join(', ')}`);
}

/**
 * Новая организация «под ключ»: администратор с временным паролем (сменит при первом входе)
 * и служба по умолчанию — без неё ядро не примет задачи без указанной службы (в том числе звонки).
 * Всё в одной транзакции: при ошибке ничего не остаётся. Пароль возвращается один раз, в базе — только отпечаток.
 */
export async function bootstrapOrganization(pool: pg.Pool, input: BootstrapInput): Promise<BootstrapResult> {
  check(input);
  const orgId = randomUUID();
  const temporaryPassword = randomBytes(12).toString('base64url');
  return withOrg(pool, orgId, async (db) => {
    await insertOrganization(db, orgId, input.name.trim());
    const adminId = await insertPerson(db, orgId, { name: input.adminName.trim(), roles: ['admin'] });
    const serviceId = await insertService(db, orgId, {
      title: input.serviceTitle?.trim() ?? 'Диспетчерская',
      deliveryMode: input.deliveryMode ?? 'manual',
      isDefault: true,
    });
    await setCredentials(db, { orgId, userId: adminId, sessionId: null }, adminId, input.adminLogin, temporaryPassword);
    await record(db, { orgId, actorId: null, action: 'org.created', objectType: 'organization', objectId: orgId, details: { adminId, serviceId } });
    return { orgId, adminId, serviceId, login: input.adminLogin, temporaryPassword };
  });
}
