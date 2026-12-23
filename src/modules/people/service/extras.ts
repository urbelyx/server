// Сотрудник глазами начальника: «не на связи», специальности, проверка уведомлений (договор 0.21.0).
import type { PoolClient } from 'pg';
import { badRequest } from '../../../http/errors.ts';
import { messengersOf, unlinkMessenger } from '../../auth/index.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/people.ts';
import { controllable, load, manageable } from './people.ts';

/** Специальности — как в старом приложении. Новые добавляются сюда. */
export const SPECIALTIES: Record<string, string> = {
  plumber: 'Сантехник', electrician: 'Электрик', welder: 'Сварщик', carpenter: 'Плотник', roofer: 'Кровельщик',
  emergency: 'Аварийная бригада', cleaner: 'Уборщик / дворник', handyman: 'Разнорабочий', lift: 'Лифтёр',
};

export const unknownSpecialties = (codes: string[]) => codes.filter((c) => !(c in SPECIALTIES));

/** Названия специальностей по кодам, для показа. */
export const titlesOfSpecialties = (codes: string[]) => codes.map((c) => SPECIALTIES[c]).filter((t): t is string => !!t);

export const specialties = () => ({ items: Object.entries(SPECIALTIES).map(([code, title]) => ({ code, title })) });

export async function setAvailability(db: PoolClient, me: Principal, id: string, availability: repo.Person['availability']) {
  await controllable(db, me, id, 'duty.manage');
  await repo.setAvailability(db, id, availability);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.availability', objectType: 'person', objectId: id, details: { availability } });
  return load(db, id);
}

export async function setSpecialties(db: PoolClient, me: Principal, id: string, codes: string[]) {
  await manageable(db, me, id);
  const unknown = unknownSpecialties(codes);
  if (unknown.length) throw badRequest(`Неизвестные специальности: ${unknown.join(', ')}`);
  await repo.setSpecialties(db, id, codes);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.specialties', objectType: 'person', objectId: id, details: { codes } });
  return load(db, id);
}

/** Проверочное уведомление уходит через журнал (модуль push), как уведомления о заявках. */
export async function pushTest(db: PoolClient, me: Principal, id: string) {
  await manageable(db, me, id);
  const { rows } = await db.query<{ n: string }>(`select count(*) as n from core.push_devices where person_id = $1`, [id]);
  const devices = Number(rows[0]!.n);
  if (devices > 0) await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.push_test', objectType: 'person', objectId: id, details: {} });
  return { devices };
}

/** Отвязать MAX сотрудника (people.manage). */
export async function unlinkPersonMessenger(db: PoolClient, me: Principal, id: string, channel: 'max') {
  await manageable(db, me, id);
  await unlinkMessenger(db, me, id, channel);
}

/** MAX сотрудника (people.manage). */
export async function personMessengers(db: PoolClient, me: Principal, id: string) {
  await manageable(db, me, id);
  return messengersOf(db, id);
}
