// Распределение домов по участкам — меняет человек с правом settings.manage, запись в журнал.
import type { PoolClient } from 'pg';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/services.ts';

export async function replaceServices(db: PoolClient, me: Principal, items: repo.HouseService[]) {
  const seen = new Set<string>();
  for (const i of items) {
    if (seen.has(i.houseId)) throw badRequest(`Дом повторяется: ${i.houseId}`);
    seen.add(i.houseId);
  }
  const found = await repo.replaceHouseServices(db, items).catch((e) => Promise.reject(fromDbError(e) ?? e));
  if (found !== items.length) throw badRequest(`Не найдено домов: ${items.length - found}`);
  const details = { count: items.length };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'houses.services', objectType: 'dictionary', objectId: null, details });
  return { items: await repo.listHouseServices(db) };
}
