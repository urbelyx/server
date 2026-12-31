import type { Operation } from '../../../contract/index.ts';
import { scopeOf } from './scope.ts';

export type Position = 'worker' | 'master' | 'chief';
export type StandInKind = 'deputy' | 'acceptance';

/** Именное полномочие: вид из rights/stand-ins.yaml договора и где действует (null — вся организация). */
export interface HeldPower {
  serviceId: string | null;
  kind: string;
  /** Действует как заместитель начальника: само замещение и переданные вместе с ним полномочия. */
  asDeputy?: boolean;
}

/** Кто делает запрос: сотрудник организации. Заполняется при входе (src/http/authenticate.ts). */
export interface Principal {
  userId: string;
  orgId: string;
  name: string;
  roles: string[];
  memberships: { serviceId: string; serviceName?: string; position: Position }[];
  /** Действующие именные полномочия сверх ролей. serviceId null — вся организация. */
  standIns?: HeldPower[];
  /** Логин входа по паролю (для «кто я»). */
  login?: string | null;
  /** Номер входа — чтобы выход закрывал именно его. */
  sessionId: string | null;
  /** Пароль временный: до смены доступны только смена пароля, выход и «кто я». */
  mustChangePassword: boolean;
  /** Приложение: телефон ждёт подтверждения начальника (второй шаг обязателен для роли). */
  waitDevice?: boolean;
  /** Панель: вход без второго шага, а для роли он обязателен — войти заново. */
  unverifiedLogin?: boolean;
}

const WHILE_TEMPORARY = new Set(['changePassword', 'logout', 'getMe']);
const WHILE_DEVICE_PENDING = new Set([...WHILE_TEMPORARY, 'getTrustedDevice', 'resetTrustedDevice', 'getAppVersion']);
const WHILE_UNVERIFIED = new Set(['logout', 'getMe']);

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
  if (principal.waitDevice && !WHILE_DEVICE_PENDING.has(operation.operationId)) {
    return { ok: false, status: 403, code: 'device_approval_required', message: 'Телефон ждёт подтверждения: его даёт начальник или кадровик' };
  }
  if (principal.unverifiedLogin && !WHILE_UNVERIFIED.has(operation.operationId)) {
    return { ok: false, status: 403, code: 'second_factor_required', message: 'Войдите заново с подтверждением на телефоне' };
  }
  if (!operation.permission || !scopeOf(principal, operation.permission)) {
    return { ok: false, status: 403, code: 'forbidden', message: 'Нет права на действие' };
  }
  return { ok: true };
}
