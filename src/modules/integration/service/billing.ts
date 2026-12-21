// Приём расчётов: оплаты и показания (по курсору), квитанции (снимок месяца), контакты плательщиков (полный список).
import type { PoolClient } from 'pg';
import { deactivateContacts, upsertContact, upsertPayment, upsertReading, type PaymentRow, type ReadingRow } from '../repo/billing.ts';
import { openReceiptSnapshot, promoteReceiptSnapshot, upsertReceipt, type ReceiptRow } from '../repo/receipts.ts';
import { saveStream, type Stream } from '../repo/state.ts';
import { eachItem, fullMark, type BatchMeta, type BatchResult } from './batch.ts';
import { phoneKey } from './phone-key.ts';

type Batch = BatchMeta & { items: unknown[] };
export type ReceiptBatch = Batch & { period: string; complete: boolean };
type Opt<T> = { [K in keyof T]?: T[K] | null };

const n = <T>(v: T | null | undefined): T | null => v ?? null;

async function done(db: PoolClient, orgId: string, stream: Stream, b: BatchMeta, full: boolean): Promise<void> {
  await saveStream(db, { orgId, connector: b.connector, stream, cursor: b.cursor ?? null, readAt: b.readAt, full });
}

/** Оплаты: изменения по курсору. Одна оплата может прийти снова (исправлена) — тогда обновится. */
export async function pushPayments(db: PoolClient, orgId: string, batch: Batch): Promise<BatchResult> {
  const k = { orgId, connector: batch.connector, readAt: batch.readAt };
  type P = Pick<PaymentRow, 'externalId' | 'accountExternalId' | 'paidOn' | 'amount'> & Opt<Pick<PaymentRow, 'period' | 'channel'>>;
  const result = await eachItem<P>(db, batch.items, 'Payment', (p) => p.externalId, (p) =>
    upsertPayment(db, k, { ...p, period: n(p.period), channel: n(p.channel) }),
  );
  await done(db, orgId, 'payments', batch, false);
  return result;
}

/** Показания приборов: изменения по курсору. */
export async function pushReadings(db: PoolClient, orgId: string, batch: Batch): Promise<BatchResult> {
  const k = { orgId, connector: batch.connector, readAt: batch.readAt };
  type R = Pick<ReadingRow, 'externalId' | 'meterExternalId' | 'accountExternalId' | 'readOn' | 'value'> &
    Opt<Pick<ReadingRow, 'period' | 'consumption' | 'inputType' | 'tariff'>>;
  const result = await eachItem<R>(db, batch.items, 'Reading', (r) => r.externalId, (r) =>
    upsertReading(db, k, { ...r, period: n(r.period), consumption: n(r.consumption), inputType: n(r.inputType), tariff: n(r.tariff) }),
  );
  await done(db, orgId, 'readings', batch, false);
  return result;
}

/** Квитанции месяца: как снимок долгов — действует прежний, пока новый не пришёл целиком. */
export async function pushReceiptSnapshot(db: PoolClient, orgId: string, batch: ReceiptBatch): Promise<BatchResult> {
  const key = { orgId, connector: batch.connector, period: batch.period };
  const snap = await openReceiptSnapshot(db, { ...key, mark: fullMark(batch) }, { complete: batch.complete, readAt: batch.readAt });
  type R = Pick<ReceiptRow, 'accountExternalId' | 'toPay'> & Opt<Omit<ReceiptRow, 'accountExternalId' | 'toPay'>>;
  const result = await eachItem<R>(db, batch.items, 'Receipt', (r) => r.accountExternalId, (r) =>
    upsertReceipt(db, snap.id, orgId, {
      accountExternalId: r.accountExternalId, toPay: r.toPay, openingBalance: n(r.openingBalance), charged: n(r.charged),
      paid: n(r.paid), closingBalance: n(r.closingBalance),
    }),
  );
  if (batch.fullEnd) await promoteReceiptSnapshot(db, snap.id, key);
  await done(db, orgId, 'receipts', batch, Boolean(batch.fullEnd));
  return result;
}

type Phone = { number: string; kind?: string | null; actualizedOn?: string | null };
type Contact = { accountExternalId: string; payerName?: string | null; payerDeceased?: boolean; phones?: Phone[] | null };

/** Контакты плательщиков: только полным списком. Пропавшие снимаются, их телефоны стираются. */
export async function pushContacts(db: PoolClient, orgId: string, batch: Batch): Promise<BatchResult> {
  const mark = batch.full ? fullMark(batch) : null;
  const k = { orgId, connector: batch.connector, readAt: batch.readAt, fullMark: mark };
  const result = await eachItem<Contact>(db, batch.items, 'Contact', (c) => c.accountExternalId, (c) => {
    const phones = c.phones ?? [];
    const keys = [...new Set(phones.map((p) => phoneKey(p.number)).filter((x): x is string => x !== null))];
    return upsertContact(db, k, {
      accountExternalId: c.accountExternalId, payerName: n(c.payerName), payerDeceased: c.payerDeceased ?? false, phones, phoneKeys: keys,
    });
  });
  const fullDone = Boolean(batch.full && batch.fullEnd);
  if (fullDone) result.deactivated = await deactivateContacts(db, { orgId, connector: batch.connector, mark: mark!, readAt: batch.readAt });
  await done(db, orgId, 'contacts', batch, fullDone);
  return result;
}
