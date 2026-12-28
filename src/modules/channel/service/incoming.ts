// Приём сообщений жителей. Сначала записать, потом разобрать: бот получает 202, как только сообщение в базе. Разбор идёт следом,
// несколькими потоками; не вышел — повторяется сам, в том числе после перезапуска ядра, а потом сообщение читает человек (unparsed.ts).
import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { interrupted, lostBase, withOrgRetry } from '../../../db/pool.ts';
import { messengerId } from '../../auth/index.ts';
import { checkItem } from '../../integration/index.ts';
import { organizationIds } from '../../tasks/index.ts';
import * as repo from '../repo/incoming.ts';
import { putOffWords } from '../repo/unparsed.ts';
import { detectHazard, HAZARD_REPLIES } from './hazard.ts';
import { acceptGroupEvent } from './house-chat/intake.ts';
import { acceptEvent, AlarmFailed, HeldFailed, type ChannelEvent } from './process.ts';
import { announce, tellGiven, wordsParsed } from './unparsed.ts';
import { enqueue } from '../repo/outbox.ts';

/** Столько сообщений разбирается одновременно: остальные подключения к базе нужны сотрудникам и ответам жителям. */
const LANES = 6;
/** Дольше бот ответа «записано» не ждёт: разбор закончится без него. */
const REPLY_MS = 2000;
/** Групповое событие, на котором ядро ошибается, бот приносит снова не больше этого числа раз. */
const GROUP_TRIES = 5;
/** База пропала посреди разбора: столько раз пробуем записать это, дальше сообщение вернётся само, когда выйдет срок разбора. */
const BASE_TRIES = 30;
const BASE_AGAIN_MS = 2000;

interface Org { pool: pg.Pool; orgId: string; actorId: string }
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const textOf = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

/** Нулевой символ и половинки эмодзи база не хранит. */
function storable(v: unknown): unknown {
  if (typeof v === 'string') return Buffer.from(v.replaceAll('\u0000', '')).toString();
  if (Array.isArray(v)) return v.map(storable);
  return isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [storable(k), storable(x)])) : v;
}

/** Часы мессенджера верим в разумных пределах: по ним сообщения разговора встают по порядку. */
function sentAt(v: unknown): string | null {
  const at = typeof v === 'string' ? Date.parse(v) : NaN;
  return at > Date.now() - 366 * 86_400_000 && at < Date.now() + 5 * 60_000 ? new Date(at).toISOString() : null;
}

/** Признак опасности в словах — чтобы разобрать раньше остальных и не ждать последней попытки. Решает потом сам разбор. */
function urgent(text: unknown): boolean {
  try {
    return typeof text === 'string' && detectHazard(text) !== null;
  } catch {
    return true;
  }
}

/** Сообщение, каким его прислал бот, в виде для записи. Формы, которой ядро не знает, не отвергаем: это слова жителя. */
function incomingOf(body: unknown): repo.NewIncoming {
  const e = isObject(body) ? body : { value: body };
  const chat = isObject(e.chat) ? textOf(e.chat.id, 64) : null;
  const badForm = chat === null || checkItem('ChannelEvent', e) !== null;
  const eventId = textOf(e.eventId, 200) ?? `bad:${createHash('sha256').update(JSON.stringify(e)).digest('hex')}`;
  return { channel: 'max', eventId, chatId: chat, payload: e, sentAt: sentAt(e.sentAt), urgent: urgent(e.text), badForm };
}

const log = (id: string, what: string, err?: unknown) => {
  const e = (err ?? {}) as { code?: string; name?: string };
  process.stderr.write(`Сообщение жителя ${id}: ${what}${err ? ` (${e.code ?? e.name ?? 'ошибка'})` : ''}\n`);
};

let running = 0;
/** Организации, где записанное может ждать свободного потока. */
const backlog = new Map<string, Org>();
/** Кто ждёт конца разбора, чтобы ответить боту. */
const waiting = new Map<string, () => void>();
let stopping = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Сообщение разобрано, или бот ждал достаточно. */
const handled = (id: string) => new Promise<void>((resolve) => {
  const done = () => {
    clearTimeout(timer);
    waiting.delete(id);
    resolve();
  };
  const timer = setTimeout(done, REPLY_MS);
  waiting.set(id, done);
});

const nextInChat = async (db: PoolClient, org: Org, c: { channel: string; chatId: string }): Promise<repo.Incoming | null> => {
  if (stopping) return null;
  await repo.lockChat(db, org.orgId, c.channel, c.chatId);
  return repo.take(db, c.channel, c.chatId);
};

async function parse(db: PoolClient, org: Org, m: repo.Incoming): Promise<repo.Incoming | null> {
  if (!(await repo.own(db, m))) return null;
  await repo.settle(db, m, await acceptEvent(db, org.orgId, org.actorId, m.payload as ChannelEvent));
  if (m.error) await wordsParsed(db, [m.id]);
  return nextInChat(db, org, m);
}

/** Чего стоила неудача: попытки самому сообщению, словам перед ним или никому, если пропала связь с базой. */
async function charge(db: PoolClient, org: Org, m: repo.Incoming, err: unknown, reason: repo.Reason): Promise<void> {
  if (lostBase(err)) return repo.wait(db, m);
  if (err instanceof HeldFailed) {
    const given = await putOffWords(db, org.orgId, err.dialogId, err.danger);
    if (given) await tellGiven(db, org.orgId, given);
    return repo.wait(db, m);
  }
  // Памятка о безопасности не ждёт, пока разбор получится.
  if (err instanceof AlarmFailed && err.kind !== 'reported' && m.attempts === 1) {
    await enqueue(db, org.orgId, m.channel, m.chatId, [{ text: HAZARD_REPLIES[err.kind], buttons: [] }]);
  }
  const { stuck, told } = await repo.putOff(db, m, reason);
  if (stuck && !told) await tellGiven(db, org.orgId, m);
}

async function failed(org: Org, m: repo.Incoming, err: unknown, reason: repo.Reason): Promise<repo.Incoming | null> {
  log(m.id, 'разобрать не вышло', err);
  for (let left = BASE_TRIES; ; left -= 1) {
    try {
      return await withOrgRetry(org.pool, org.orgId, async (db) => {
        await charge(db, org, m, err, reason);
        await announce(db, org.orgId);
        return nextInChat(db, org, m);
      });
    } catch (again) {
      if (left <= 1 || stopping || !lostBase(again)) throw again;
      await sleep(BASE_AGAIN_MS);
    }
  }
}

/** Разобрать одно сообщение. Ответ — следующее из того же разговора. */
async function one(org: Org, m: repo.Incoming): Promise<repo.Incoming | null> {
  try {
    if (checkItem('ChannelEvent', m.payload)) return await failed(org, m, new Error('форма'), 'bad_form');
    return await withOrgRetry(org.pool, org.orgId, (db) => parse(db, org, m)).catch((err: unknown) => failed(org, m, err, 'failed'));
  } catch (err) {
    // База не отвечает: сообщение в ней, вернёмся к нему, когда выйдет срок разбора.
    log(m.id, 'отложено, база не отвечает', err);
    return null;
  } finally {
    waiting.get(m.id)?.();
  }
}

/** Что разбирать следующим, если в разговоре больше ничего: опасное, потом самое давнее. */
async function nextOf(org: Org): Promise<repo.Incoming | null> {
  return withOrgRetry(org.pool, org.orgId, async (db) => {
    for (const c of await repo.readyChats(db, LANES)) {
      const m = await nextInChat(db, org, c);
      if (m) return m;
    }
    return null;
  });
}

async function fromBacklog(): Promise<[Org, repo.Incoming] | null> {
  for (const [orgId, org] of stopping ? [] : backlog) {
    // Снимаем раньше, чем смотрим: записанное в эту минуту поставит отметку снова.
    backlog.delete(orgId);
    const m = await nextOf(org);
    if (!m) continue;
    backlog.set(orgId, org);
    if (running < LANES) void lane();
    return [org, m];
  }
  return null;
}

/** Поток разбора: разговор за разговором, пока есть что разбирать. Сам он не падает: ошибку показывает журнал. */
async function lane(first?: [Org, repo.Incoming]): Promise<void> {
  running += 1;
  try {
    for (let at = first ?? (await fromBacklog()); at; at = await fromBacklog()) {
      const [org] = at;
      for (let m: repo.Incoming | null = at[1]; m; m = await one(org, m));
    }
  } catch (err) {
    log('—', 'разбор остановился, начнётся снова', err);
  } finally {
    running -= 1;
  }
}

/** Соседи пишут в домовом чате: слова в очередь не кладём, записан только номер (хранит их сам чат, repo/house-chats.ts). */
const groupFailures = new Map<string, number>();
async function receiveGroup(org: Org, m: repo.NewIncoming): Promise<boolean> {
  const work = (db: PoolClient, parseIt: boolean) => repo.storeSeen(db, org.orgId, m.channel, m.eventId)
    .then(async (fresh) => {
      if (fresh && parseIt) await acceptGroupEvent(db, org.orgId, m.payload as ChannelEvent);
      return fresh;
    });
  try {
    const fresh = await withOrgRetry(org.pool, org.orgId, (db) => work(db, !m.badForm));
    groupFailures.delete(m.eventId);
    return fresh;
  } catch (err) {
    if (lostBase(err) || interrupted(err)) throw err;
    const n = (groupFailures.get(m.eventId) ?? 0) + 1;
    groupFailures.set(m.eventId, n);
    if (n < GROUP_TRIES) throw err;
    log(m.eventId, 'в домовом чате разобрать не вышло, пропущено', err);
    groupFailures.delete(m.eventId);
    return withOrgRetry(org.pool, org.orgId, (db) => work(db, false));
  }
}

/** Записать сообщение и, если есть свободный поток, сразу взять его в разбор. */
async function record(org: Org, m: repo.NewIncoming, takeNow: boolean): Promise<{ id: string | null; next: repo.Incoming | null }> {
  return withOrgRetry(org.pool, org.orgId, async (db) => {
    if (m.chatId) await repo.lockChat(db, org.orgId, m.channel, m.chatId);
    const id = await repo.store(db, org.orgId, m);
    if (!id) return { id, next: null };
    if (m.badForm) {
      await announce(db, org.orgId);
      if (m.chatId) await tellGiven(db, org.orgId, { channel: m.channel, chatId: m.chatId });
      return { id, next: null };
    }
    return { id, next: takeNow ? await repo.take(db, m.channel, m.chatId!) : null };
  });
}

/**
 * Событие от бота. Ответ означает одно: сообщение записано и не пропадёт. Обычно к этому времени оно уже и разобрано, но если разбор
 * затянулся, бот его не ждёт. База не приняла — ошибка, и бот принесёт событие снова.
 */
export async function receive(pool: pg.Pool, orgId: string, actorId: string, body: unknown): Promise<{ accepted: true; duplicate: boolean }> {
  const org: Org = { pool, orgId, actorId };
  const m = incomingOf(storable(body));
  const { chat } = m.payload as { chat?: { kind?: unknown } };
  if (isObject(chat) && chat.kind === 'group') return { accepted: true, duplicate: !(await receiveGroup(org, m)) };
  const { id, next } = await record(org, m, running < LANES);
  if (!id || m.badForm) return { accepted: true, duplicate: !id };
  const parsed = handled(id);
  if (next) void lane([org, next]);
  else {
    backlog.set(orgId, org);
    if (running < LANES) void lane();
  }
  await parsed;
  return { accepted: true, duplicate: false };
}

/** Раз в две секунды: повторы после неудач, прерванное остановкой ядра и сигналы, которых ещё нет. */
export async function runIncoming(pool: pg.Pool): Promise<void> {
  let failure: unknown = null;
  for (const orgId of await organizationIds(pool)) {
    try {
      const actorId = await withOrgRetry(pool, orgId, async (db) => {
        await announce(db, orgId);
        return (await repo.readyChats(db, 1)).length ? messengerId(db) : null;
      });
      if (actorId) backlog.set(orgId, { pool, orgId, actorId });
    } catch (err) {
      failure ??= err;
    }
  }
  if (backlog.size && running < LANES) void lane();
  if (failure) throw failure;
}

/** Все потоки закончили (или вышло время). */
export async function lanesIdle(ms = 10_000): Promise<void> {
  for (const until = Date.now() + ms; running > 0 && Date.now() < until;) await sleep(20);
}

/** Ядро останавливается: начатое закончить, нового не брать. Остальное записано и дождётся запуска. */
export async function stopIncoming(): Promise<void> {
  stopping = true;
  await lanesIdle();
}

/** Ядро запустилось: прерванный разбор продолжается сразу. */
export async function recoverIncoming(pool: pg.Pool): Promise<void> {
  for (const orgId of await organizationIds(pool)) await withOrgRetry(pool, orgId, async (db) => wordsParsed(db, await repo.recover(db)));
}

const KEEP_DAYS = 90;
/** Номера разобранных сообщений хранятся три месяца. */
export async function runIncomingCleanup(pool: pg.Pool): Promise<void> {
  for (const orgId of await organizationIds(pool)) await withOrgRetry(pool, orgId, (db) => repo.forget(db, KEEP_DAYS));
}
