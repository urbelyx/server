// Показание жителя из бота: только по прибору на подтверждённом счёте жителя. Проверки — check.ts.
import type { Queryable } from '../../../db/pool.ts';
import { conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { ownMeter, residentMeters } from '../repo/meters.ts';
import { addSubmission, decideSubmission, recentCount, submissionById } from '../repo/submissions.ts';
import { checkReading, parseReading, type Verdict } from './check.ts';
import { ORG_TZ } from './exports.ts';

export const MAX_PER_DAY = 20;

export type SubmitResult =
  | { kind: 'bad_value' }
  | { kind: 'no_meter' }
  | { kind: 'too_many' }
  | (Verdict & { kind: 'done'; value: string; service: string; previous: { value: string; readOn: string } | null; digits: number | null });

export { residentMeters };

export async function submitReading(db: Queryable, who: { orgId: string; residentId: string }, meterId: string, text: string): Promise<SubmitResult> {
  const value = parseReading(text);
  if (value === null) return { kind: 'bad_value' };
  const m = await ownMeter(db, who.residentId, meterId);
  if (!m) return { kind: 'no_meter' };
  if ((await recentCount(db, who.residentId)) >= MAX_PER_DAY) return { kind: 'too_many' };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: ORG_TZ }).format(new Date());
  const v = checkReading(m, value, today);
  await addSubmission(db, {
    orgId: who.orgId, residentId: who.residentId, linkId: m.linkId, connector: m.connector, meterExternalId: m.externalId,
    accountExternalId: m.accountExternalId, value, previous: m.last, status: v.status, problem: v.problem,
  });
  return { kind: 'done', ...v, value, service: m.service, previous: m.last, digits: m.digits };
}

const RULE = {
  accept: { from: ['review'] as const, to: 'accepted' as const, journal: 'readings.accepted' as const },
  reject: { from: ['review', 'accepted'] as const, to: 'rejected' as const, journal: 'readings.rejected' as const },
};

export async function decideReading(db: Queryable, me: Principal, id: string, action: keyof typeof RULE) {
  if (!(await submissionById(db, id))) throw notFound();
  const r = RULE[action];
  if (!(await decideSubmission(db, id, [...r.from], r.to, me.userId))) throw conflict('Показание уже не ждёт этого решения', 'submission_state');
  await record(db, { orgId: me.orgId, actorId: me.userId, action: r.journal, objectType: 'meter_submission', objectId: id, details: {} });
  return (await submissionById(db, id))!;
}
