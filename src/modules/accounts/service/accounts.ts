// Карточки жителя и дома: охват по службе, журнал открытия карточки (без личных данных).
import type { Queryable } from '../../../db/pool.ts';
import { notFound } from '../../../http/errors.ts';
import { normalizeAddress } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { serviceFilter, type Principal } from '../../rights/index.ts';
import { accountHead, botLinkOf, contactOf, debtOf, metersOf, paymentsOf, receiptOf } from '../repo/card.ts';
import { houseHead, tasksOf } from '../repo/house.ts';
import { searchAccounts } from '../repo/search.ts';

const PERM = 'accounts.view';

/**
 * Строка поиска: номер счёта (одно «слово» из цифр, допускаются - и /) — точно;
 * иначе слова адреса и «кв N» в конце.
 */
export function parseQuery(q: string): { number?: string; words: string[]; premise?: string } {
  const t = q.trim();
  if (/^\d[\d/-]*$/.test(t)) return { number: t, words: [] };
  const words = (s: string) => normalizeAddress(s).split(' ').filter(Boolean).slice(0, 10);
  const m = /(?:^|\s)кв\.?\s*([0-9а-яa-z/-]+)\s*$/iu.exec(t);
  return m ? { words: words(t.slice(0, m.index)), premise: m[1] } : { words: words(t) };
}

export async function findAccounts(db: Queryable, me: Principal, q: { q: string; houseId?: string; limit?: number; offset?: number }) {
  return searchAccounts(db, {
    ...parseQuery(q.q), houseId: q.houseId, services: serviceFilter(me, PERM), limit: q.limit ?? 50, offset: q.offset ?? 0,
  });
}

export async function accountCard(db: Queryable, me: Principal, id: string) {
  const head = await accountHead(db, id, serviceFilter(me, PERM));
  if (!head) throw notFound();
  const k = { connector: head.connector, externalId: head.externalId };
  // По очереди: одно соединение с базой не выполняет запросы параллельно.
  const contact = await contactOf(db, k);
  const debt = await debtOf(db, k);
  const receipt = await receiptOf(db, k);
  const payments = await paymentsOf(db, k);
  const meters = await metersOf(db, k);
  const botLink = await botLinkOf(db, k);
  const tasks = head.houseId ? await tasksOf(db, head.houseId, head.premise) : [];
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'accounts.card_opened', objectType: 'account', objectId: id, details: {} });
  const pub = {
    id: head.id, number: head.number, houseId: head.houseId, address: head.address, premise: head.premise, entrance: head.entrance,
    floor: head.floor, active: head.active, serviceName: head.serviceName, dataAt: head.dataAt,
  };
  return { ...pub, ...contact, debt, receipt, payments, meters, tasks, botLink };
}

export async function houseCard(db: Queryable, me: Principal, houseId: string) {
  const head = await houseHead(db, houseId, serviceFilter(me, PERM));
  if (!head) throw notFound();
  return { ...head, tasks: await tasksOf(db, houseId, null) };
}
