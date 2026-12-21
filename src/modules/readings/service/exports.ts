// Файл показаний: только вручную, только при галочке readingsExport, по одному непроверенному файлу.
// Перед файлом показания проверяются ещё раз: прибор мог перестать действовать, пройти срок поверки,
// а в учётной системе могло появиться показание больше переданного.
import { createHash } from 'node:crypto';
import type { Queryable } from '../../../db/pool.ts';
import { conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { acceptedForExport, decideExport, exportById, exportFile, insertExport, rejectStale, todaySeq, type Candidate } from '../repo/exports.ts';
import { buildXml, fileName } from './xml.ts';

export const ORG_TZ = process.env.ORG_TIME_ZONE ?? 'Asia/Yekaterinburg';

/** Почему принятое показание больше не годится для файла; null — годится. digits неизвестна — пока не в файл. */
export function staleProblem(c: Candidate, today: string): string | null | 'skip' {
  if (!c.active) return 'inactive';
  if ((c.tariffs ?? 1) > 1) return 'multi_tariff';
  if (c.nextVerificationOn && c.nextVerificationOn < today) return 'verification_overdue';
  if (c.lastValue !== null && Number(c.value) < Number(c.lastValue)) return 'less_than_previous';
  if (!c.digits) return 'skip';
  if (c.value.split('.')[0]!.length > c.digits) return 'too_long';
  return null;
}

const todayIn = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());

/** Принятые, которые больше не годятся, — в «не принято» с причиной. Отдельной записью до сборки, чтобы не откатились с 409. */
export async function dropStale(db: Queryable): Promise<void> {
  const today = todayIn(ORG_TZ);
  for (const c of await acceptedForExport(db, ORG_TZ)) {
    const p = staleProblem(c, today);
    if (p !== null && p !== 'skip') await rejectStale(db, c.id, p);
  }
}

export async function buildExport(db: Queryable, me: Principal) {
  if (!(await getOrgSettings(db)).readingsExport) throw conflict('Файл показаний выключен в настройках организации', 'readings_export_off');
  await db.query(`select pg_advisory_xact_lock(hashtext('readings-export:' || $1))`, [me.orgId]);
  const { rows } = await db.query(`select 1 from integration.readings_exports where status = 'built' limit 1`);
  if (rows.length) throw conflict('Прошлый файл ещё не проверен и не отброшен', 'export_pending');
  const today = todayIn(ORG_TZ);
  const good: Candidate[] = [];
  for (const c of await acceptedForExport(db, ORG_TZ)) {
    const p = staleProblem(c, today);
    if (p === null) good.push(c);
    else if (p !== 'skip') await rejectStale(db, c.id, p);
  }
  if (good.length === 0) throw conflict('Нет принятых показаний для файла', 'nothing_to_export');
  const body = buildXml(good.map((c) => ({ meterExternalId: c.meterExternalId, digits: c.digits!, value: c.value, readOn: c.readOn })));
  const sha256 = createHash('sha256').update(body).digest('hex');
  const id = await insertExport(db, { orgId: me.orgId, fileName: fileName(today, await todaySeq(db, ORG_TZ)), body, sha256, ids: good.map((c) => c.id), by: me.userId });
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'readings.export_built', objectType: 'readings_export', objectId: id, details: { rows: good.length, sha256 } });
  return (await exportById(db, id))!;
}

export async function downloadExport(db: Queryable, me: Principal, id: string) {
  const f = await exportFile(db, id);
  if (!f) throw notFound();
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'readings.export_downloaded', objectType: 'readings_export', objectId: id, details: {} });
  return f;
}

export async function markExport(db: Queryable, me: Principal, id: string, to: 'checked' | 'discarded', note: string | null) {
  if (!(await exportById(db, id))) throw notFound();
  if (!(await decideExport(db, id, to, me.userId, note))) throw conflict('Файл уже отмечен', 'export_state');
  await record(db, { orgId: me.orgId, actorId: me.userId, action: `readings.export_${to}`, objectType: 'readings_export', objectId: id, details: {} });
  return (await exportById(db, id))!;
}
