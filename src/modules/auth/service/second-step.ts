// Второй шаг входа в панель: подтверждение на доверенном телефоне в приложении Urbelyx (со сверкой числа)
// или 6 цифр — из приложения Urbelyx (секрет телефона) или из приложения-аутентификатора, если подключено.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Queryable } from '../../../db/pool.ts';
import { conflict, forbidden, HttpError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as challenges from '../repo/challenges.ts';
import * as devices from '../repo/devices.ts';
import * as sf from '../repo/second-factor.ts';
import { openSecret, verifyCode } from './totp.ts';

export const CHALLENGE_TTL_MS = 2 * 60_000;
const MAX_PENDING = 3;

export const challengeHash = (c: string) => createHash('sha256').update(`urbelyx-challenge:${c}`).digest();

/** Подходит ли код: приложение-аутентификатор или любой доверенный телефон. Принятый код второй раз не пройдёт. */
export async function verifyAnyCode(db: Queryable, personId: string, code: string): Promise<boolean> {
  const own = await sf.secondFactorOf(db, personId);
  if (own?.secret && own.enabledAt) {
    const step = verifyCode(openSecret(own.secret), code, own.lastStep);
    if (step !== null) return (await sf.markUsed(db, personId, step), true);
  }
  for (const d of await devices.approvedDevices(db, personId)) {
    if (!d.secret) continue;
    const step = verifyCode(openSecret(d.secret), code, d.lastStep);
    if (step !== null) return (await devices.markStep(db, d.id, step), true);
  }
  return false;
}

/** Есть ли чем подтвердить вход: доверенный телефон с приложением или приложение-аутентификатор. */
export async function confirmMethods(db: Queryable, personId: string): Promise<{ app: boolean; code: boolean; pendingDevice: boolean }> {
  const own = await sf.secondFactorOf(db, personId);
  const all = await devices.devicesOfPerson(db, personId);
  const approved = all.filter((d) => d.approvedAt);
  return {
    app: approved.length > 0,
    code: Boolean(own?.enabledAt) || approved.some((d) => d.secret),
    pendingDevice: all.some((d) => !d.approvedAt),
  };
}

/** Откуда вход — понятной строкой: «Панель, Chrome, Windows». */
export function whereFrom(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const browser = /YaBrowser/.test(ua) ? 'Яндекс Браузер' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera'
    : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'браузер';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android'
    : /iPhone|iPad/.test(ua) ? 'iPhone' : /Linux/.test(ua) ? 'Linux' : '';
  return ['Панель', browser, os].filter(Boolean).join(', ');
}

function numbers(): { number: string; choices: string[] } {
  const set = new Set<string>();
  while (set.size < 3) set.add(String(randomInt(10, 100)));
  const choices = [...set];
  return { number: choices[randomInt(0, 3)]!, choices };
}

/** Начать ожидание подтверждения: уведомление уходит на доверенные телефоны (через журнал). */
export async function startChallenge(
  db: Queryable, who: { orgId: string; personId: string }, meta: { ip: string | null; userAgent?: string },
) {
  if ((await challenges.pendingCount(db, who.personId)) >= MAX_PENDING) {
    throw new HttpError(429, 'too_many_requests', 'Слишком много ожидающих входов. Подождите 2 минуты');
  }
  const challenge = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
  const { number, choices } = numbers();
  const id = await challenges.insertChallenge(db, {
    ...who, hash: challengeHash(challenge), number, choices, where: whereFrom(meta.userAgent), ip: meta.ip, expiresAt,
  });
  await record(db, { orgId: who.orgId, actorId: who.personId, action: 'auth.login_requested', objectType: 'person', objectId: who.personId, details: { requestId: id } });
  return { challenge, expiresAt, number, methods: ['app', 'code'] as const };
}

interface Actor {
  orgId: string;
  userId: string;
  sessionId: string | null;
}

async function trustedDeviceOf(db: Queryable, me: Actor): Promise<string> {
  const s = me.sessionId ? await devices.sessionDevice(db, me.sessionId) : null;
  if (!s?.deviceId || !s.approved) throw forbidden();
  return s.deviceId;
}

/** Ждущие входы в панель — только на доверенном телефоне. */
export async function loginRequests(db: PoolClient, me: Actor) {
  await trustedDeviceOf(db, me);
  const rows = await challenges.pendingOf(db, me.userId);
  return { items: rows.map((r) => ({ id: r.id, client: 'web', ip: r.ip, where: r.where, choices: r.choices, createdAt: r.createdAt, expiresAt: r.expiresAt })) };
}

/** «Да, это я» (с нажатым числом) или «Нет». Не то число — отказ. */
export async function decide(db: PoolClient, me: Actor, id: string, decision: 'approve' | 'deny', number?: string) {
  const deviceId = await trustedDeviceOf(db, me);
  const c = await challenges.challengeById(db, id);
  if (!c || c.personId !== me.userId) throw notFound();
  if (c.state !== 'pending' || c.expired) throw conflict('Этот вход уже не ждёт ответа', 'not_pending');
  const ok = decision === 'approve' && number === c.number;
  await challenges.move(db, id, 'pending', ok ? 'approved' : 'denied', deviceId);
  const action = ok ? 'auth.login_approved' : 'auth.login_denied';
  await record(db, { orgId: me.orgId, actorId: me.userId, action, objectType: 'person', objectId: me.userId, details: { requestId: id, wrongNumber: decision === 'approve' && !ok } });
}
