// Подтверждение, изменение сроков, восстановление (полное и по частям) и отмена.
import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { closeSignals } from '../../signals/index.ts';
import { reopenLinked } from '../../tasks/index.ts';
import { addHistory } from '../repo/list.ts';
import * as repo from '../repo/outages.ts';
import { ensureRight } from './access.ts';
import { ensureUnique } from './duplicates.ts';
import { sameUnit, startOf, type PlaceInput, type Unit } from './places.ts';
import { badState, changesOf, checkPeriod, fieldsOf, journal, lockOutage, placed, placeRef, type Fields } from './register.ts';
import { fitAt } from './verify.ts';

/** Уточнять больше нечего: сигнал «проверьте отключение» закрывается. */
const settled = (db: PoolClient, id: string, reason: string) => closeSignals(db, { kind: 'outage_check', subjectId: id, reason });

/**
 * Время отключения исправили: обращения, которые пришли до него или после восстановления, оно уже не объясняет, и они
 * возвращаются диспетчеру. Сведения для журнала.
 */
async function reopenOutside(db: PoolClient, me: Principal, o: repo.OutageFull): Promise<{ reopened?: number }> {
  const reopened = await reopenLinked(db, me, o.id, (where) => fitAt(o, where) !== null);
  return reopened ? { reopened } : {};
}

type V = { expectedVersion?: number };

export async function confirm(db: PoolClient, me: Principal, id: string, v: V): Promise<repo.OutageFull> {
  const o = await lockOutage(db, me, id, v.expectedVersion);
  await ensureRight(db, me, 'outages.confirm', o);
  const waiting = o.places.filter((p) => !p.confirmedAt);
  if (o.state !== 'draft' && !(o.state === 'confirmed' && waiting.length)) throw badState(o);
  await repo.confirmAll(db, id, me.userId);
  await addHistory(db, me.orgId, id, me.userId, 'confirmed', { places: o.state === 'confirmed' ? waiting.map(placeRef) : [] });
  await journal(db, me, id, 'confirmed', { places: waiting.length });
  return (await repo.getOutage(db, id))!;
}

export interface TermsInput extends V {
  reason?: string;
  plannedStartAt?: string | null;
  actualStartAt?: string | null;
  plannedEndAt?: string | null;
  note?: string;
}

export async function changeTerms(db: PoolClient, me: Principal, id: string, input: TermsInput): Promise<repo.OutageFull> {
  const o = await lockOutage(db, me, id, input.expectedVersion);
  await ensureRight(db, me, 'outages.confirm', o);
  if (o.state !== 'confirmed') throw badState(o);
  const old = fieldsOf(o);
  const pick = (k: 'plannedStartAt' | 'actualStartAt' | 'plannedEndAt') => (input[k] === undefined ? old[k] : input[k]!);
  const next: Fields = {
    ...old, reason: input.reason?.trim() || old.reason,
    plannedStartAt: pick('plannedStartAt'), actualStartAt: pick('actualStartAt'), plannedEndAt: pick('plannedEndAt'),
  };
  const changes = changesOf(old, next);
  if (!changes.length) throw badRequest('Ничего не изменилось');
  checkPeriod(next);
  if (changes.some((c) => c.field !== 'reason')) {
    await repo.lockResource(db, me.orgId, o.resource);
    await ensureUnique(db, o.resource, o.places.filter((p) => !p.restoredAt), next, id);
  }
  await repo.updateFields(db, id, next);
  if (changes.some((c) => c.field === 'plannedEndAt')) await settled(db, id, 'terms');
  await addHistory(db, me.orgId, id, me.userId, 'terms', { changes, note: input.note });
  const after = (await repo.getOutage(db, id))!;
  const reopened = changes.some((c) => c.field === 'plannedStartAt' || c.field === 'actualStartAt') ? await reopenOutside(db, me, after) : {};
  await journal(db, me, id, 'terms', { fields: changes.map((c) => c.field), ...reopened });
  return after;
}

interface Restoring {
  ids: string[];
  /** Подъезды и стояки внутри целиком отключённого дома: отдельной строки у них не было. */
  inside: Unit[];
}

/** Какие строки закрывает присланное место. Дом целиком закрывает и свои подъезды со стояками. */
function restoring(o: repo.OutageFull, units: Unit[]): Restoring {
  const out: Restoring = { ids: [], inside: [] };
  for (const u of units) {
    const here = o.places.filter((p) => p.houseId === u.houseId && p.confirmedAt && !p.restoredAt);
    const rows = u.part === 'house' ? here : here.filter((p) => sameUnit(p, u));
    const known = o.places.some((p) => sameUnit(p, u));
    if (rows.length) out.ids.push(...rows.map((p) => p.id));
    else if (!known && here.some((p) => p.part === 'house')) out.inside.push(u);
    else throw conflict('Здесь отключение уже не действует или место не подтверждено', 'not_here');
  }
  return out;
}

function restoredAt(o: repo.OutageFull, raw: string | undefined): string {
  const at = raw ? new Date(raw) : new Date();
  if (at.getTime() > Date.now() + 5 * 60_000) throw badRequest('Время восстановления не может быть в будущем');
  if (at < startOf(o)) throw badRequest('Восстановление не может быть раньше начала отключения');
  return at.toISOString();
}

export interface RestoreInput extends V {
  places?: PlaceInput[];
  restoredAt?: string;
  note?: string;
}

/** Без мест — восстановлено везде. Отключение завершается, когда восстановлены все места и ни одно не ждёт подтверждения. */
export async function restore(db: PoolClient, me: Principal, id: string, input: RestoreInput): Promise<repo.OutageFull> {
  const o = await lockOutage(db, me, id, input.expectedVersion);
  await ensureRight(db, me, 'outages.close', o);
  if (o.state !== 'confirmed') throw badState(o);
  if (startOf(o) > new Date()) throw conflict('Отключение ещё не началось', 'not_started');
  const at = restoredAt(o, input.restoredAt);
  const units = input.places ? await placed(db, input.places) : [];
  const part = input.places ? restoring(o, units) : { ids: o.places.filter((p) => p.confirmedAt).map((p) => p.id), inside: [] };
  await repo.restorePlaces(db, part.ids, me.userId, at);
  await repo.insertRestored(db, me.orgId, id, part.inside, me.userId, at);
  const after = (await repo.getOutage(db, id))!;
  const done = !input.places || after.places.every((p) => p.confirmedAt && p.restoredAt);
  if (done) {
    const last = after.places.reduce((m, p) => (p.restoredAt && p.restoredAt > m ? p.restoredAt : m), new Date(at));
    await repo.finish(db, id, me.userId, last.toISOString());
    await settled(db, id, 'finished');
  } else {
    await repo.touch(db, id);
  }
  await addHistory(db, me.orgId, id, me.userId, done ? 'finished' : 'restored', {
    note: input.note, places: units.map(placeRef), changes: [{ field: 'actualEndAt', from: null, to: at }],
  });
  const reopened = input.restoredAt ? await reopenOutside(db, me, after) : {};
  await journal(db, me, id, done ? 'finished' : 'restored', { places: part.ids.length + part.inside.length, ...reopened });
  return (await repo.getOutage(db, id))!;
}

export async function cancel(db: PoolClient, me: Principal, id: string, input: { reason: string } & V): Promise<repo.OutageFull> {
  const o = await lockOutage(db, me, id, input.expectedVersion);
  await ensureRight(db, me, 'outages.confirm', o);
  if (o.state !== 'draft' && o.state !== 'confirmed') throw badState(o);
  const reason = input.reason.trim();
  if (!reason) throw badRequest('Укажите причину');
  await repo.cancel(db, id, me.userId, reason);
  await settled(db, id, 'cancelled');
  const reopened = await reopenLinked(db, me, id);
  await addHistory(db, me.orgId, id, me.userId, 'cancelled', { note: reason });
  await journal(db, me, id, 'cancelled', { reopened });
  return (await repo.getOutage(db, id))!;
}
