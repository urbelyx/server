// Карточки жителя и дома: охват по службе, журнал открытия карточки (без личных данных).
import type { Queryable } from '../../../db/pool.ts';
import { notFound } from '../../../http/errors.ts';
import { normalizeAddress } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { scopeOf, serviceFilter, type Principal } from '../../rights/index.ts';
import { accountHead, botLinkOf, contactOf, debtOf, metersOf, paymentsOf, receiptOf } from '../repo/card.ts';
import { houseHead, tasksOf } from '../repo/house.ts';
import { searchAccounts } from '../repo/search.ts';

const PERM = 'accounts.view';

/** Деньги жителя — четыре отдельных права (решение владельца 31.12.2026), карточка открыта шире. */
const MONEY = { debt: 'debts.view', charges: 'charges.view', payments: 'payments.view', receipts: 'receipts.view' } as const;
type Hidden = keyof typeof MONEY;
const hiddenFrom = (me: Principal) => (Object.keys(MONEY) as Hidden[]).filter((k) => scopeOf(me, MONEY[k]) !== 'org');

type Debt = NonNullable<Awaited<ReturnType<typeof debtOf>>>;
type Receipt = NonNullable<Awaited<ReturnType<typeof receiptOf>>>;

/** Без суммы долг остаётся как «есть, месяцев: N»; переплата и текущее начисление долгом не считаются. */
function debtSeen(d: Debt | null, hide: Set<Hidden>) {
  if (!d || !hide.has('debt')) return d;
  const months = d.amount > 0 ? d.months : 0;
  return months > 0 || d.powerOffSince ? { ...d, amount: null, months } : null;
}

/** Квитанция целиком — receipts.view; без него — только те строки, на которые есть своё право. */
function receiptSeen(r: Receipt | null, hide: Set<Hidden>) {
  if (!r || !hide.has('receipts')) return r;
  if (hide.has('charges') && hide.has('payments')) return null;
  return {
    period: r.period, openingBalance: null, charged: hide.has('charges') ? null : r.charged, paid: hide.has('payments') ? null : r.paid,
    toPay: null, closingBalance: null,
  };
}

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
  const hidden = hiddenFrom(me);
  const hide = new Set(hidden);
  const debt = debtSeen(await debtOf(db, k), hide);
  const receipt = receiptSeen(await receiptOf(db, k), hide);
  const payments = hide.has('payments') ? [] : await paymentsOf(db, k);
  const meters = await metersOf(db, k);
  const botLink = await botLinkOf(db, k);
  const tasks = head.houseId ? await tasksOf(db, head.houseId, head.premise) : [];
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'accounts.card_opened', objectType: 'account', objectId: id, details: {} });
  const pub = {
    id: head.id, number: head.number, houseId: head.houseId, address: head.address, premise: head.premise, entrance: head.entrance,
    floor: head.floor, active: head.active, serviceName: head.serviceName, dataAt: head.dataAt,
  };
  return { ...pub, ...contact, debt, receipt, payments, hidden, meters, tasks, botLink };
}

export async function houseCard(db: Queryable, me: Principal, houseId: string) {
  const head = await houseHead(db, houseId, serviceFilter(me, PERM));
  if (!head) throw notFound();
  const debtors = hiddenFrom(me).includes('debt') ? { ...head.debtors, amount: null } : head.debtors;
  return { ...head, debtors, tasks: await tasksOf(db, houseId, null) };
}
