import type { Operation } from '../../../contract/index.ts';
import { hasPermission } from './grants.ts';

export type Position = 'worker' | 'master' | 'chief';

/** Кто делает запрос: сотрудник организации. Заполняется при входе (src/http/authenticate.ts). */
export interface Principal {
  userId: string;
  orgId: string;
  name: string;
  roles: string[];
  memberships: { serviceId: string; serviceName?: string; position: Position }[];
  /** Номер входа — чтобы выход закрывал именно его. */
  sessionId: string | null;
  /** Пароль временный: до смены доступны только смена пароля, выход и «кто я». */
  mustChangePassword: boolean;
  /** Второй шаг обязателен для роли, а не подключён: доступны только «кто я», выход, пароль и /auth/second-factor/*. */
  mustSetUpSecondFactor?: boolean;
}

const WHILE_TEMPORARY = new Set(['changePassword', 'logout', 'getMe']);
const WHILE_NO_SECOND_FACTOR = new Set([
  ...WHILE_TEMPORARY, 'getSecondFactor', 'startSecondFactorSetup', 'confirmSecondFactorSetup', 'getAppVersion',
]);

export type Decision =
  | { ok: true }
  | { ok: false; status: 401 | 403 | 500; code: string; message: string };

/** Решение по запросу строго по договору: открыт он или какое право нужно. */
export function authorize(principal: Principal | null, operation: Operation | undefined): Decision {
  if (!operation) {
    return { ok: false, status: 500, code: 'not_in_contract', message: 'Запроса нет в договоре' };
  }
  if (operation.public) return { ok: true };
  if (!principal) return { ok: false, status: 401, code: 'unauthorized', message: 'Нужен вход' };
  if (principal.mustChangePassword && !WHILE_TEMPORARY.has(operation.operationId)) {
    return { ok: false, status: 403, code: 'password_change_required', message: 'Сначала смените временный пароль' };
  }
  if (principal.mustSetUpSecondFactor && !WHILE_NO_SECOND_FACTOR.has(operation.operationId)) {
    return { ok: false, status: 403, code: 'second_factor_setup_required', message: 'Сначала подключите второй шаг входа' };
  }
  if (!operation.permission || !hasPermission(principal.roles, operation.permission)) {
    return { ok: false, status: 403, code: 'forbidden', message: 'Нет права на действие' };
  }
  return { ok: true };
}
