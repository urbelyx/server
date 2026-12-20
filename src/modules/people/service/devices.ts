// Телефоны сотрудников: подтвердить новый, отвязать потерянный. Права — people.manage на сотрудника.
import type { PoolClient } from 'pg';
import { approveDevice, devicesOfPerson, listDevices, removeDevice } from '../../auth/index.ts';
import type { Principal } from '../../rights/index.ts';
import { canManage, manageable } from './people.ts';

export async function devices(db: PoolClient, me: Principal, state: 'pending' | 'approved' | 'all' = 'pending') {
  const all = await listDevices(db, state);
  const mine = [];
  for (const d of all) if (await canManage(db, me, d.personId)) mine.push(d);
  return { items: mine };
}

export async function personDevices(db: PoolClient, me: Principal, personId: string) {
  await manageable(db, me, personId);
  return { items: await devicesOfPerson(db, personId) };
}

export async function approve(db: PoolClient, me: Principal, personId: string, deviceId: string) {
  await manageable(db, me, personId);
  await approveDevice(db, me, personId, deviceId);
}

export async function remove(db: PoolClient, me: Principal, personId: string, deviceId: string) {
  await manageable(db, me, personId);
  await removeDevice(db, me, personId, deviceId);
}
