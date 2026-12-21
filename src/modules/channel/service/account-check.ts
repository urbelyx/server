// Проверка личности жителя по лицевому счёту и сводка по привязанным счетам (порты движка на базе).
// Правила: номер жителя — только кнопкой мессенджера; номер счёта + сумма из последней квитанции;
// телефон совпал с учётной системой — привязка сразу, иначе ждёт сотрудника. 3 неудачи за сутки у жителя
// или 5 по номеру счёта — пауза на сутки.
import type { Queryable } from '../../../db/pool.ts';
import { phoneKey } from '../../integration/index.ts';
import { candidates, failures, latestReceiptPeriod, recordCheck, type Candidate } from '../repo/account-check.ts';
import { addLink, decide, residentLinks, staleLinks } from '../repo/account-links.ts';
import { recentlyRejected } from '../repo/account-staff.ts';
import { confirmedSummaries, type AccountSummary } from '../repo/account-summary.ts';
import type { DialogRef } from './ports.ts';

export const MAX_RESIDENT_FAILS = 3;
export const MAX_ACCOUNT_FAILS = 5;

export type AmountField = 'toPay' | 'charged';
export type VerifyResult =
  | { kind: 'confirmed' }
  | { kind: 'pending' }
  | { kind: 'wrong'; left: number }
  | { kind: 'locked' };

export interface AccountPorts {
  accountStart(number: string): Promise<{ locked: boolean; field: AmountField; period: string | null }>;
  accountVerify(number: string, amount: number, field: AmountField): Promise<VerifyResult>;
  /** Сводка по подтверждённым счетам; привязки, у которых в учётной системе сменились телефон или плательщик, снимаются. */
  accountSummary(): Promise<{ confirmed: AccountSummary[]; pending: number; revoked: number; rejected: boolean }>;
  accountUnlink(): Promise<number>;
}

/** «1 234,56 руб.» → 1234.56; не сумма — null. */
export function parseAmount(text: string): number | null {
  const t = text.replace(/\s|руб(лей|ля|\.)?|р\.|₽/giu, '').replace(',', '.');
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(t)) return null;
  return Number(t);
}

/** Номер лицевого счёта: только цифры (дефисы и пробелы отбрасываются), от 4 до 20. */
export function parseAccountNumber(text: string): string | null {
  const t = text.replace(/[\s-]/g, '');
  return /^\d{4,20}$/.test(t) ? t : null;
}

const same = (a: string | null, b: number) => a !== null && Math.abs(Number(a) - b) < 0.005;

async function locked(db: Queryable, residentId: string, number: string): Promise<boolean> {
  const f = await failures(db, residentId, number);
  return f.resident >= MAX_RESIDENT_FAILS || f.account >= MAX_ACCOUNT_FAILS;
}

/** Решение по совпавшей квитанции: телефон из мессенджера есть среди телефонов счёта — сразу, иначе — к сотруднику. */
function linkDecision(c: Candidate, key: string) {
  if (c.deceased) return { status: 'pending' as const, method: null, reason: null };
  if (c.phoneKeys.length === 0) return { status: 'pending' as const, method: null, reason: 'no_phone' as const };
  if (c.phoneKeys.includes(key)) return { status: 'confirmed' as const, method: 'phone' as const, reason: null };
  return { status: 'pending' as const, method: null, reason: 'phone_mismatch' as const };
}

export function dbAccountPorts(db: Queryable, ref: DialogRef, residentPhone: () => Promise<string | null>): AccountPorts {
  return {
    async accountStart(number) {
      if (await locked(db, ref.residentId, number)) return { locked: true, field: 'toPay', period: null };
      const found = await candidates(db, number);
      // Неверный номер не выдаём: спрашиваем сумму так же, как для верного.
      const weak = found.some((c) => c.weak);
      return { locked: false, field: weak ? 'charged' : 'toPay', period: found[0]?.period ?? (await latestReceiptPeriod(db)) };
    },
    async accountVerify(number, amount, field) {
      if (await locked(db, ref.residentId, number)) return { kind: 'locked' };
      const key = phoneKey(await residentPhone());
      const match = (await candidates(db, number)).find((c) => same(field === 'charged' ? c.charged : c.toPay, amount));
      if (!match || !key) {
        await recordCheck(db, ref.orgId, ref.residentId, number, false);
        const f = await failures(db, ref.residentId, number);
        const left = Math.min(MAX_RESIDENT_FAILS - f.resident, MAX_ACCOUNT_FAILS - f.account);
        return left <= 0 ? { kind: 'locked' } : { kind: 'wrong', left };
      }
      await recordCheck(db, ref.orgId, ref.residentId, number, true);
      const d = linkDecision(match, key);
      const link = await addLink(db, {
        orgId: ref.orgId, residentId: ref.residentId, channel: ref.channel, chatId: ref.chatId, connector: match.connector,
        accountExternalId: match.externalId, ...d, phoneKey: key, payerKey: match.payerKey,
      });
      return { kind: link.status === 'confirmed' ? 'confirmed' : 'pending' };
    },
    async accountSummary() {
      const stale = await staleLinks(db, ref.residentId);
      for (const s of stale) await decide(db, s.id, ['confirmed'], { status: 'revoked', reason: s.reason });
      const links = await residentLinks(db, ref.residentId);
      return {
        confirmed: await confirmedSummaries(db, ref.residentId), pending: links.filter((l) => l.status === 'pending').length,
        revoked: stale.length, rejected: await recentlyRejected(db, ref.residentId),
      };
    },
    async accountUnlink() {
      let n = 0;
      for (const l of await residentLinks(db, ref.residentId)) {
        if (await decide(db, l.id, ['pending', 'confirmed'], { status: 'revoked', reason: 'by_resident' })) n += 1;
      }
      return n;
    },
  };
}
