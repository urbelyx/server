// Сводка директору: раз в сутки одно уведомление с числами, сам список — в панели и приложении.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import { withOrg } from '../../../db/pool.ts';
import { forbidden } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { peopleWithRole } from '../../people/index.ts';
import { sendToPerson, type PushLog, type Sender } from '../../push/index.ts';
import { roleScopeOf, type Principal } from '../../rights/index.ts';
import { absentNow } from '../../services/index.ts';
import { getOrgSettings, type SignalRules } from '../../settings/index.ts';
import { claimDay, overduePart, reviewPart, unansweredPart } from '../repo/digest.ts';
import { localTime } from './clock.ts';

const LIMIT = 100;

async function collect(db: PoolClient, rules: SignalRules, now: Date) {
  const at = now.toISOString();
  const overdue = await overduePart(db, at, LIMIT);
  const reviews = await reviewPart(db, at, LIMIT, rules.reviewDigestHours, rules.reviewEmergencyDigestHours);
  const unanswered = await unansweredPart(db, at, LIMIT);
  return {
    at, overdue: overdue.items, overdueTotal: overdue.total, reviews: reviews.items, reviewsTotal: reviews.total,
    unanswered: unanswered.items, unansweredTotal: unanswered.total,
  };
}

/** Сводка сейчас — тому, кто видит задачи всей организации. */
export async function digest(db: PoolClient, me: Principal) {
  if (roleScopeOf(me, 'tasks.view') !== 'org') throw forbidden();
  return collect(db, (await getOrgSettings(db)).signalRules, new Date(await dbNow(db)));
}

function text(d: Awaited<ReturnType<typeof collect>>): string {
  const parts = [
    d.unansweredTotal ? `без ответа: ${d.unansweredTotal}` : '', d.overdueTotal ? `просрочено: ${d.overdueTotal}` : '',
    d.reviewsTotal ? `долго ждут приёмки: ${d.reviewsTotal}` : '',
  ].filter(Boolean).join(', ');
  return parts.charAt(0).toUpperCase() + parts.slice(1);
}

/** После сбоя отправки — не раньше чем через пять минут. */
const RETRY_MS = 5 * 60_000;
const retryAt = new Map<string, number>();

/** Раз в сутки после назначенного времени. Сервер стоял в это время — уйдёт, когда поднимется, в тот же день. */
export async function sendDigest(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  if ((retryAt.get(orgId) ?? 0) > now.getTime()) return 0;
  return withOrg(pool, orgId, async (db) => {
    const { signalRules: rules } = await getOrgSettings(db);
    const local = localTime(rules.workHours.timezone, now);
    if (local.time < rules.digestAt || !(await claimDay(db, orgId, local.date))) return 0;
    const d = await collect(db, rules, now);
    const directors = (await peopleWithRole(db, 'director')).map((p) => p.id);
    const absent = await absentNow(db, directors, now.toISOString());
    const present = directors.filter((id) => !absent.has(id));
    const to = d.overdueTotal + d.reviewsTotal + d.unansweredTotal > 0 ? (present.length ? present : directors) : [];
    const data = {
      type: 'digest', channel: 'escalated', screen: 'home', title: 'Сводка за день', body: text(d), lockText: 'Сводка за день', sentAt: now.toISOString(),
    };
    const results = [];
    for (const id of to) results.push(await sendToPerson(db, sender, id, data, { highPriority: false, ttlSeconds: 12 * 3600 }, log));
    const sent = results.filter((r) => r === 'sent').length;
    if (!sent && results.includes('failed')) {
      retryAt.set(orgId, now.getTime() + RETRY_MS);
      return 0;
    }
    const details = { day: local.date, overdue: d.overdueTotal, reviews: d.reviewsTotal, unanswered: d.unansweredTotal, recipients: to.length, sent };
    await record(db, { orgId, actorId: null, action: 'signals.digest', objectType: 'organization', objectId: orgId, details });
    return sent;
  });
}
