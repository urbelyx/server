// Приём обращений из журнала звонков внешней системы: каждое обращение — своя задача ядра или оповещение по дому; склейки нет.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrgRetry } from '../../../db/pool.ts';
import { conflict } from '../../../http/errors.ts';
import { detectHazard } from '../../hazard/index.ts';
import { houseByExternal, resolveHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { noticeFromSource } from '../../notices/index.ts';
import { callComplaint, isPlannedNotice, matchOutage } from '../../outages/index.ts';
import { getDefaultService } from '../../services/index.ts';
import { firstCallAt, taskFromCall, type CallState } from '../../tasks/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { findCall, lockDispatch, saveCall } from '../repo/calls.ts';
import { workTypeForTopic } from '../repo/mappings.ts';
import { saveStream } from '../repo/state.ts';
import { eachItem, isNewer, type BatchMeta, type BatchResult, type Outcome } from './batch.ts';
import { hintsFor, loadRules } from './hints.ts';
import { refusedCall } from './refused.ts';
import { serviceFor } from './route.ts';

/** Записи последних суток перед подключением — ещё не история: по ним может идти авария. */
const DAY = 24 * 60 * 60_000;

interface Call {
  externalId: string;
  receivedAt: string;
  topicCode: string;
  topicText?: string | null;
  text?: string | null;
  address: { text: string; houseExternalId?: string | null; premise?: string | null; entrance?: string | null };
  applicantPhone?: string | null;
  routedTo?: string | null;
  externalDueAt?: string | null;
  state: CallState;
  externalStateCode?: string | null;
}

export interface Who {
  orgId: string;
  actorId: string;
  connector: string;
  readAt: string;
  /** Обращения раньше этого времени — история, загруженная при подключении. Всё, что позже, поступило при нас, даже если пришло через неделю простоя. */
  since: number;
  /**
   * Уточнения темы оператора на всю пачку (считаются заранее в отдельном потоке) — по самой записи пачки,
   * а не по номеру обращения: одно обращение может прийти в пачке дважды с разным текстом.
   */
  hints: Map<object, string | null>;
}

type Target = { taskId: string | null; noticeId: string | null; result: Outcome };

/** Плановые работы и отключения (вид работ-оповещение) — черновик оповещения по дому, не задача. */
async function toNotice(db: PoolClient, w: Who, c: Call, title: string, houseId: string | null): Promise<Target> {
  const n = await noticeFromSource(db, w.actorId, {
    orgId: w.orgId, houseId, addressText: c.address.text, title, text: c.text ?? null, sourceKind: 'call',
    sourceId: `${w.connector}:${c.externalId}`, receivedAt: c.receivedAt, untilAt: c.externalDueAt ?? null, externalState: c.state,
  });
  return { taskId: null, noticeId: n.noticeId, result: n.result };
}

/**
 * Звонок о ресурсе, который в это время был отключён по адресу. Опасность, своя поломка и ресурс, который не отключали, —
 * обычный порядок. Названо несколько ресурсов — отключены должны быть все.
 */
async function outageFor(db: PoolClient, w: Who, c: Call, wt: WorkType | null, houseId: string | null) {
  const topic = c.topicText ?? c.topicCode;
  if (!houseId || detectHazard(c.text ?? '') || detectHazard(topic)) return null;
  const resources = callComplaint({ topic, workType: wt?.title, hint: w.hints.get(c), text: c.text ?? null });
  if (!resources) return null;
  let first: { id: string; overdue: boolean } | null = null;
  for (const resource of resources) {
    const m = await matchOutage(db, { resource, houseId, entrance: c.address.entrance, at: c.receivedAt });
    if (!m) return null;
    first ??= { id: m.outage.id, overdue: m.overdue };
  }
  return first;
}

async function toTask(db: PoolClient, w: Who, c: Call, wt: WorkType | null, houseId: string | null, taskId: string | null): Promise<Target> {
  // Дом нужен до выбора службы: участок дома — одно из правил распределения.
  const house = houseId ?? (taskId ? null : await resolveHouse(db, c.address.text));
  const outage = taskId ? null : await outageFor(db, w, c, wt, house);
  const route = taskId ? null : await serviceFor(db, w.connector, c.routedTo, house, wt);
  const t = await taskFromCall(db, w.orgId, w.actorId, {
    sourceId: `${w.connector}:${c.externalId}`, receivedAt: c.receivedAt, workTypeId: wt?.id ?? null,
    serviceId: route?.serviceId ?? null, houseAttention: route?.attention,
    topicLabel: c.topicText ?? c.topicCode, hint: w.hints.get(c) ?? null, text: c.text ?? null,
    address: { houseId: house, text: c.address.text, premise: c.address.premise ?? null, entrance: c.address.entrance ?? null },
    applicantPhone: c.applicantPhone ?? null, externalDueAt: c.externalDueAt ?? null, state: c.state, outage,
    history: Date.parse(c.receivedAt) < w.since,
  }, taskId);
  return { taskId: t.taskId, noticeId: null, result: t.result };
}

async function acceptCall(db: PoolClient, w: Who, c: Call): Promise<Outcome> {
  const existing = await findCall(db, w.connector, c.externalId);
  if (existing && isNewer(existing.readAt, w.readAt)) return 'unchanged';
  const houseId = c.address.houseExternalId ? await houseByExternal(db, w.connector, c.address.houseExternalId) : null;
  const wtId = await workTypeForTopic(db, w.connector, c.topicCode);
  const wt = wtId ? await getWorkType(db, wtId) : null;
  // Плановые отключения учётная система ведёт обычными темами: узнаём их по словам, жалобы остаются заявками.
  const planned = Boolean(wt?.notification) || isPlannedNotice(c.topicText ?? c.topicCode, c.text ?? null);
  // Названа опасность — это заявка, даже среди слов о плановых работах: черновик оповещения никого не позовёт.
  const danger = detectHazard(c.text ?? '') !== null;
  // Обращение, уже ставшее задачей или оповещением, своим видом не меняется; опасность, дописанная к оповещению, заводит заявку.
  const over = c.state === 'finished' || c.state === 'cancelled';
  const asNotice = existing ? existing.taskId === null && (!danger || over) : planned && !danger;
  const target = asNotice
    ? await toNotice(db, w, c, wt?.title ?? c.topicText ?? c.topicCode, houseId)
    : await toTask(db, w, c, wt?.notification ? null : wt, houseId, existing?.taskId ?? null);
  const changed = await saveCall(db, {
    orgId: w.orgId, connector: w.connector, externalId: c.externalId, receivedAt: c.receivedAt, topicCode: c.topicCode,
    state: c.state, externalStateCode: c.externalStateCode ?? null, routedTo: c.routedTo ?? null,
    externalDueAt: c.externalDueAt ?? null, taskId: target.taskId, noticeId: target.noticeId, readAt: w.readAt,
  });
  if (!existing) return 'created';
  return changed || target.result === 'updated' ? 'updated' : 'unchanged';
}

/** Уточнения для всех обращений пачки одним прогоном в отдельном потоке. Негодные записи пропускаются — их отвергнет проверка. */
async function batchHints(db: PoolClient, orgId: string, connector: string, items: unknown[]): Promise<Map<object, string | null>> {
  const calls = items.filter((i): i is Partial<Call> => typeof i === 'object' && i !== null)
    .filter((c) => typeof c.externalId === 'string' && typeof c.topicCode === 'string' && typeof c.text === 'string');
  const list = [];
  for (const c of calls) list.push({ text: c.text, workTypeId: await workTypeForTopic(db, connector, c.topicCode!) });
  const labels = await hintsFor(db, orgId, await loadRules(db), list);
  return new Map(calls.map((c, i) => [c, labels[i] ?? null]));
}

/**
 * Столько звонков ядро записывает одним действием базы. Пока оно идёт, сигналы об авариях этих домов заняты, и новую тревогу проверка
 * (signals/service/run.ts) завести не может: пачка в 500 звонков одним действием держала бы её больше минуты. И каждый звонок дома
 * переписывает ту же опасность, а прежние строки база убирает только после конца действия: чем оно длиннее, тем дороже каждый звонок.
 */
const PORTION = 25;

/** Одна часть пачки, начиная с места from, — в транзакции вызывающего. */
export async function recordPart(db: PoolClient, who: Who, items: unknown[], from: number): Promise<BatchResult> {
  await lockDispatch(db, who.orgId);
  // Класть звонки некуда: пусть подождут у агента, пока службу укажут. Отказать каждому по отдельности — значит потерять их.
  if (!(await getDefaultService(db))) throw conflict('Нет службы по умолчанию: звонки ждут у агента', 'no_default_service');
  return eachItem<Call>(db, items, 'Call', (c) => c.externalId, (c) => acceptCall(db, who, c), from, (raw) => refusedCall(db, who, raw));
}

async function inPortions(pool: pg.Pool, who: Who, items: unknown[]): Promise<BatchResult> {
  const sum: BatchResult = { received: items.length, created: 0, updated: 0, unchanged: 0, rejected: [] };
  for (let from = 0; from < items.length; from += PORTION) {
    const part = await withOrgRetry(pool, who.orgId, (db) => recordPart(db, who, items.slice(from, from + PORTION), from));
    for (const k of ['created', 'updated', 'unchanged'] as const) sum[k] += part[k];
    sum.rejected.push(...part.rejected);
  }
  return sum;
}

/**
 * Правила (README модуля): вид работ — по словарю тем; служба — передача с приоритетом, дом не свой — диспетчер, иначе участок дома,
 * иначе передача внешней системы, иначе служба вида работ или по умолчанию; тема неизвестна — задача в очереди
 * с пометкой unknown_topic. Уточнение темы оператора — в заголовке, текст оператора не меняется.
 * Место чтения записывается последним: оборвалось посередине — агент пришлёт пачку снова, а принятое ядро узнает по номеру обращения.
 */
export async function pushCalls(pool: pg.Pool, me: { orgId: string; userId: string }, batch: BatchMeta & { items: unknown[] }): Promise<BatchResult> {
  const { orgId, userId: actorId } = me;
  const { connector, readAt } = batch;
  const who = await withOrgRetry(pool, orgId, async (db): Promise<Who> => ({
    orgId, actorId, connector, readAt, hints: await batchHints(db, orgId, connector, batch.items),
    since: (await firstCallAt(db, connector) ?? new Date()).getTime() - DAY,
  }));
  const result = await inPortions(pool, who, batch.items);
  await withOrgRetry(pool, orgId, async (db) => {
    if (result.rejected.length > 0) {
      // Отвергнутую запись агент второй раз не пришлёт: след остаётся в журнале, чтобы человек нашёл звонок во внешней системе.
      const externalIds = result.rejected.slice(0, 50).map((r) => r.externalId);
      const details = { connector, items: result.rejected.length, externalIds };
      await record(db, { orgId, actorId, action: 'integration.calls_rejected', objectType: 'dictionary', objectId: null, details });
    }
    await saveStream(db, { orgId, connector, stream: 'calls', cursor: batch.cursor ?? null, readAt, full: false });
  });
  return result;
}
