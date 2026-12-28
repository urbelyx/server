// Доверенный телефон: новый телефон человека, для роли которого обязателен второй шаг, ждёт подтверждения
// начальника или администратора. Подтверждённый телефон получает (один раз) секрет для кодов входа в панель.
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { brandName } from '../../../brand.ts';
import type { Queryable } from '../../../db/pool.ts';
import { conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { hasPermission } from '../../rights/index.ts';
import { approverCandidates } from '../repo/approvers.ts';
import * as repo from '../repo/devices.ts';
import { requiredFor } from './second-factor.ts';
import { newSecret, sealSecret } from './totp.ts';

export type DeviceApproval = 'not_required' | 'pending' | 'approved' | 'none';

interface Actor {
  orgId: string;
  userId: string;
  sessionId: string | null;
  roles: string[];
}

export const deviceKeyHash = (deviceId: string) => createHash('sha256').update(`urbelyx-device:${deviceId}`).digest();

/** Телефон при входе из приложения. approvedBy — вход по коду от мастера: телефон сразу доверенный. */
export async function deviceAtLogin(
  db: Queryable, who: { orgId: string; personId: string; roles: string[] },
  device: { id?: string; name?: string }, approvedBy?: string,
): Promise<{ deviceId: string | null; approval: DeviceApproval }> {
  const required = await requiredFor(db, who.roles);
  if (!device.id) return { deviceId: null, approval: required ? 'none' : 'not_required' };
  const d = await repo.upsertDevice(db, {
    orgId: who.orgId, personId: who.personId, keyHash: deviceKeyHash(device.id), name: (device.name ?? '').slice(0, 100), approvedBy,
  });
  if (d.approvedAt) return { deviceId: d.id, approval: 'approved' };
  if (!required) return { deviceId: d.id, approval: 'not_required' };
  if (d.created) {
    await record(db, { orgId: who.orgId, actorId: who.personId, action: 'auth.device_pending', objectType: 'person', objectId: who.personId, details: { deviceId: d.id } });
  }
  return { deviceId: d.id, approval: 'pending' };
}

/** Кто может подтвердить телефон человека (по таблице прав people.manage). */
export async function approversOf(db: Queryable, personId: string) {
  return (await approverCandidates(db, personId)).filter((a) => hasPermission(a.roles, 'people.manage'));
}

async function waitingFor(db: Queryable, personId: string): Promise<string | null> {
  const list = await approversOf(db, personId);
  const chiefs = list.filter((a) => a.serviceTitle);
  const shown = (chiefs.length ? chiefs : list).slice(0, 2);
  if (!shown.length) return null;
  return shown.map((a) => (a.serviceTitle ? `Начальник: ${a.serviceTitle} — ${a.name}` : `Администратор: ${a.name}`)).join('; ');
}

/** Состояние телефона этого входа; секрет для кодов — один раз после подтверждения. */
export async function myDevice(db: PoolClient, me: Actor) {
  const s = me.sessionId ? await repo.sessionDevice(db, me.sessionId) : null;
  const required = await requiredFor(db, me.roles);
  const d = s?.deviceId ? await repo.deviceById(db, s.deviceId) : null;
  if (!d) {
    const state = required && s?.client === 'android' ? 'none' : 'not_required';
    return { state, name: null, waitingFor: null, message: state === 'none' ? `Обновите приложение «${brandName()}»` : 'Подтверждение телефона не нужно' };
  }
  if (!d.approvedAt) {
    if (!required) return { state: 'not_required', name: d.name, waitingFor: null, message: 'Подтверждение телефона не нужно' };
    const who = await waitingFor(db, me.userId);
    const message = `Телефон ждёт подтверждения${who ? `. Подтвердить может ${who}` : ''}. Позвоните, чтобы подтвердили быстрее`;
    return { state: 'pending', name: d.name, waitingFor: who, message };
  }
  const out = { state: 'approved', name: d.name, waitingFor: null, message: 'Телефон подтверждён' };
  if (d.secretDeliveredAt) return out;
  const secret = newSecret();
  if (!(await repo.deliverSecret(db, d.id, sealSecret(secret)))) return out;
  return { ...out, secret };
}

/** Секрет потерян (очистили данные): телефон снова ждёт подтверждения. */
export async function resetMyDevice(db: PoolClient, me: Actor): Promise<void> {
  const s = me.sessionId ? await repo.sessionDevice(db, me.sessionId) : null;
  if (!s?.deviceId) throw conflict('Этот вход не с телефона', 'no_device');
  await repo.unapprove(db, s.deviceId);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.device_pending', objectType: 'person', objectId: me.userId, details: { deviceId: s.deviceId, reset: true } });
}

const view = (d: repo.DeviceRow & { personName?: string }) => ({
  id: d.id, personId: d.personId, personName: d.personName, name: d.name, state: d.approvedAt ? 'approved' : 'pending',
  createdAt: d.createdAt, approvedAt: d.approvedAt, lastSeenAt: d.lastSeenAt,
});

export const listDevices = async (db: Queryable, state: 'pending' | 'approved' | 'all') => (await repo.listDevices(db, state)).map(view);
export const devicesOfPerson = async (db: Queryable, personId: string) => (await repo.devicesOfPerson(db, personId)).map(view);

/** Подтвердить телефон. Права на сотрудника проверяет модуль people. */
export async function approveDevice(db: PoolClient, me: { orgId: string; userId: string }, personId: string, deviceId: string) {
  const d = await repo.deviceById(db, deviceId);
  if (!d || d.personId !== personId) throw notFound();
  if (!(await repo.approve(db, deviceId, me.userId))) throw conflict('Телефон уже подтверждён', 'already_approved');
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.device_approved', objectType: 'person', objectId: personId, details: { deviceId } });
}

export async function removeDevice(db: PoolClient, me: { orgId: string; userId: string }, personId: string, deviceId: string) {
  if (!(await repo.revoke(db, personId, deviceId))) throw notFound();
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.device_removed', objectType: 'person', objectId: personId, details: { deviceId } });
}

/**
 * Проверка входа при каждом запросе (для ролей, где второй шаг обязателен): приложение — телефон подтверждён;
 * панель — вход прошёл второй шаг. Включили обязательность — старые входы панели войдут заново.
 */
export async function sessionGate(db: Queryable, sessionId: string | null, roles: string[]) {
  if (!sessionId || !(await requiredFor(db, roles))) return { waitDevice: false, unverifiedLogin: false };
  const s = await repo.sessionDevice(db, sessionId);
  if (!s) return { waitDevice: false, unverifiedLogin: false };
  return s.client === 'android' ? { waitDevice: !s.approved, unverifiedLogin: false } : { waitDevice: false, unverifiedLogin: !s.verified };
}
