// Договор из репозитория api (папка contract/, обновляется npm run contract:sync).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type Scope = 'own' | 'service' | 'org';

export interface Grant {
  permission: string;
  scope: Scope;
}

export interface Operation {
  operationId: string;
  method: string;
  path: string;
  permission: string | null;
  public: boolean;
}

export interface RightsCatalog {
  contract: string;
  permissions: { code: string; title: string; scopes: Scope[] }[];
  roles: { code: string; title: string; privileged?: boolean; grants: Grant[] }[];
  /** Виды именных полномочий: замещение, поручения и права, которые модули дают человеку сверх роли. */
  standIns: StandInSpec[];
  operations: Operation[];
}

export interface StandInSpec {
  code: string;
  title: string;
  /** Где можно назначить: в службе или на всю организацию. */
  scopes: ('service' | 'org')[];
  /** Человек обязан состоять в службе, position — и занимать эту должность. */
  inService?: boolean;
  position?: string;
  grants: string[];
}

let cached: RightsCatalog | null = null;

export function loadContract(dir = resolve('contract')): RightsCatalog {
  if (!cached) cached = JSON.parse(readFileSync(resolve(dir, 'rights.json'), 'utf8')) as RightsCatalog;
  return cached;
}

export function findOperation(operationId: string): Operation | undefined {
  return loadContract().operations.find((op) => op.operationId === operationId);
}

export function draftOperationIds(dir = resolve('contract')): Set<string> {
  const spec = JSON.parse(readFileSync(resolve(dir, 'openapi.json'), 'utf8'));
  const ids = new Set<string>();
  for (const item of Object.values<Record<string, { operationId?: string; 'x-status'?: string }>>(spec.paths)) {
    for (const op of Object.values(item)) {
      if (op?.['x-status'] === 'draft' && op.operationId) ids.add(op.operationId);
    }
  }
  return ids;
}
