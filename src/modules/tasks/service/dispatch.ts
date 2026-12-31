// Подбор исполнителя: один шаг по заявке — предложить, ждать смену, расширить круг, позвать человека.
// Всё в транзакции вызвавшего; строка заявки и подбор организации уже заблокированы (repo/dispatch.ts).
import type { PoolClient } from 'pg';
import { record, type JournalStep } from '../../journal/index.ts';
import { getService, type OfferRules } from '../../services/index.ts';
import { closeSignals, openSignal } from '../../signals/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { workersOf } from '../repo/candidates.ts';
import * as rows from '../repo/dispatch.ts';
import * as offers from '../repo/offers.ts';
import { decide, whyUnfit, type DispatchReason, type Worker } from './dispatch-rules.ts';

const MINUTE = 60_000;
/** Запас: подбор считается живым ещё немного после ожидаемого шага, потом подъём по срокам работает как обычно. */
const MARGIN = 2 * MINUTE;
/** Как часто перепроверять ожидание смены: график могли поправить, человек — вернуться на связь. */
const RECHECK = MINUTE;
/** Все заняты прежними предложениями — вернуться к заявке через столько. */
const BUSY_RETRY = 15_000;

const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);

/** Общее для заявок одного прохода: правила служб, виды работ и исполнители читаются по одному разу. */
export class Round {
  readonly db: PoolClient;
  readonly orgId: string;
  readonly now: Date;
  private workers = new Map<string, Worker[]>();
  private rules = new Map<string, OfferRules>();
  private works = new Map<string, WorkType | null>();
  constructor(db: PoolClient, orgId: string, now: Date) {
    this.db = db;
    this.orgId = orgId;
    this.now = now;
  }

  async workersIn(serviceId: string): Promise<Worker[]> {
    if (!this.workers.has(serviceId)) this.workers.set(serviceId, await workersOf(this.db, serviceId, this.now));
    return this.workers.get(serviceId)!;
  }
  async rulesOf(serviceId: string): Promise<OfferRules> {
    if (!this.rules.has(serviceId)) this.rules.set(serviceId, (await getService(this.db, serviceId))!.offers);
    return this.rules.get(serviceId)!;
  }
  async work(id: string | null): Promise<WorkType | null> {
    if (!id) return null;
    if (!this.works.has(id)) this.works.set(id, await getWorkType(this.db, id));
    return this.works.get(id)!;
  }
  /** Сложность заявки: поправленная человеком, иначе по виду работ. */
  async weight(d: rows.DispatchRow): Promise<number> {
    return d.complexity ?? (await this.work(d.workTypeId))?.complexity ?? 2;
  }
  private known = (ids: string[]) => [...this.workers.values()].flat().filter((w) => ids.includes(w.id));
  /** Предложение сразу прибавляет загрузку — следующая заявка прохода достанется другому. */
  offered(personIds: string[], weight: number): void {
    for (const w of this.known(personIds)) {
      w.load += weight;
      w.pending += 1;
      w.lastOfferedAt = this.now.getTime();
    }
  }
  /** Время ответа вышло — место под новые заявки освободилось. */
  released(personIds: string[], weight: number): void {
    for (const w of this.known(personIds)) {
      w.load -= weight;
      w.pending -= 1;
    }
  }
}

const journal = (r: Round, taskId: string, action: JournalStep<'tasks.'>, details: Record<string, unknown>, actorId: string | null = null) =>
  record(r.db, { orgId: r.orgId, actorId, action: `tasks.${action}`, objectType: 'task', objectId: taskId, details });

async function offerTo(r: Round, d: rows.DispatchRow, people: Worker[], wave: 'first' | 'next' | 'wider'): Promise<void> {
  const rules = await r.rulesOf(d.serviceId);
  const personIds = people.map((p) => p.id);
  await offers.insertOffers(r.db, r.orgId, {
    taskId: d.taskId, cycle: d.cycle, personIds, offeredAt: r.now, expiresAt: plus(r.now, rules.alertMinutes * MINUTE) });
  await rows.clearAlert(r.db, d.taskId);
  await endSignals(r.db, d.taskId, 'offered');
  await journal(r, d.taskId, 'offered', { personIds, cycle: d.cycle, wave });
  r.offered(personIds, await r.weight(d));
}

/** Кого звать: ответственного службы и дежурного диспетчера либо только диспетчера. Порядок и повторы — у сигналов. */
const SIGNAL: Record<DispatchReason, 'not_accepted' | 'needs_manual'> = {
  not_accepted: 'not_accepted', all_declined: 'not_accepted', no_candidates: 'not_accepted',
  no_schedule: 'needs_manual', no_specialty: 'needs_manual', due_before_shift: 'needs_manual', switched_off: 'needs_manual',
};

/** Одна заявка — один открытый сигнал подбора: более широкий заменяет узкий, узкий поверх широкого не нужен. */
async function signal(r: Round, d: rows.DispatchRow, reason: DispatchReason): Promise<void> {
  const kind = SIGNAL[reason];
  if (kind === 'needs_manual' && d.alerts.some((x) => SIGNAL[x] === 'not_accepted')) return;
  if (kind === 'not_accepted') await closeSignals(r.db, { kind: 'needs_manual', subjectId: d.taskId, reason: 'replaced' });
  await openSignal(r.db, { orgId: r.orgId, kind, taskId: d.taskId, subjectId: d.taskId, serviceId: d.serviceId });
}

async function endSignals(db: PoolClient, taskId: string, reason: string): Promise<void> {
  for (const kind of ['not_accepted', 'needs_manual'] as const) await closeSignals(db, { kind, subjectId: taskId, reason });
}

/** Позвать людей: о каждой причине — один раз за подбор. */
async function alert(r: Round, d: rows.DispatchRow, reason: DispatchReason): Promise<void> {
  if (d.alerts.includes(reason)) return;
  await signal(r, d, reason);
  d.alerts.push(reason);
  await rows.saveAlert(r.db, d.taskId, reason);
  await journal(r, d.taskId, 'dispatch_alerted', { reason, serviceId: d.serviceId });
}

async function toPeople(r: Round, d: rows.DispatchRow, reason: DispatchReason, state: 'manual' | 'alerted'): Promise<void> {
  await alert(r, d, reason);
  r.released(await offers.expireOffers(r.db, d.taskId, r.now), await r.weight(d));
  await rows.saveDispatch(r.db, d.taskId, { state, nextRunAt: null, activeUntil: null, waitingUntil: null });
}

/** Служба не работает: ждать подходящей смены. Срок истечёт раньше — предупредить дежурного диспетчера заранее. */
async function waitShift(r: Round, d: rows.DispatchRow, until: Date, noOne: boolean): Promise<void> {
  if (noOne) await alert(r, d, 'no_candidates');
  if (d.dueAt < until) await alert(r, d, 'due_before_shift');
  if (d.state !== 'waiting_shift' || d.waitingUntil?.getTime() !== until.getTime()) {
    await journal(r, d.taskId, 'dispatch_waiting', { until: until.toISOString() });
  }
  await rows.saveDispatch(r.db, d.taskId, {
    state: 'waiting_shift', waitingUntil: until, nextRunAt: new Date(Math.min(until.getTime(), r.now.getTime() + RECHECK)),
    // Людей уже позвали — напоминание по сроку «не взяли» остаётся; иначе ждём молча.
    activeUntil: noOne ? null : plus(until, MARGIN),
  });
}

/** Первый шаг: предложить наименее загруженным либо ждать смену, либо передать человеку. */
async function begin(r: Round, d: rows.DispatchRow): Promise<void> {
  const rules = await r.rulesOf(d.serviceId);
  const decision = decide(await r.work(d.workTypeId), await r.workersIn(d.serviceId), rules.minShiftMinutes, r.now);
  if (decision.kind === 'manual') return toPeople(r, d, decision.reason, 'manual');
  if (decision.kind === 'wait') return waitShift(r, d, new Date(decision.until), decision.alert !== null);
  const first = decision.free.filter((w) => w.pending < rules.maxPending).slice(0, rules.count);
  if (first.length === 0) {
    // Все ещё не ответили на прежние предложения: заявка ждёт очереди, «не взяли» считается с начала смены.
    const since = d.countingFrom ?? r.now;
    return rows.saveDispatch(r.db, d.taskId, {
      state: 'queued', waitingUntil: null, nextRunAt: plus(r.now, BUSY_RETRY), countingFrom: since,
      activeUntil: plus(since, rules.alertMinutes * MINUTE + MARGIN) });
  }
  await offerTo(r, d, first, 'first');
  await rows.saveDispatch(r.db, d.taskId, {
    state: 'offering', waitingUntil: null, firstOfferAt: r.now, countingFrom: r.now,
    nextRunAt: plus(r.now, rules.widenMinutes * MINUTE), activeUntil: plus(r.now, rules.alertMinutes * MINUTE + MARGIN) });
}

/** Подходящие на смене, кому в этом подборе ещё не предлагали. */
async function fresh(r: Round, d: rows.DispatchRow, seen: string[]): Promise<Worker[]> {
  const rules = await r.rulesOf(d.serviceId);
  const decision = decide(await r.work(d.workTypeId), await r.workersIn(d.serviceId), rules.minShiftMinutes, r.now);
  return decision.kind === 'offer' ? decision.free.filter((w) => !seen.includes(w.id)) : [];
}

/** Никто не принял: через widenMinutes — всем остальным подходящим, через alertMinutes — руководителю и диспетчеру. */
async function goOn(r: Round, d: rows.DispatchRow): Promise<void> {
  // Предложения отозвали, пока раздача была выключена, и её включили снова: подбор с начала.
  if (!(await offers.offersOf(r.db, d.taskId, d.cycle)).some((o) => o.status === 'offered')) {
    return rows.startCycle(r.db, r.orgId, d.taskId, r.now, plus(r.now, MARGIN));
  }
  const rules = await r.rulesOf(d.serviceId);
  const first = d.firstOfferAt!;
  const alertAt = plus(first, rules.alertMinutes * MINUTE);
  if (!d.widenedAt && r.now >= plus(first, rules.widenMinutes * MINUTE)) {
    const seen = (await offers.offersOf(r.db, d.taskId, d.cycle)).map((o) => o.personId);
    const rest = await fresh(r, d, seen);
    if (rest.length) await offerTo(r, d, rest, 'wider');
    await rows.saveDispatch(r.db, d.taskId, { state: 'offering', nextRunAt: alertAt, widenedAt: r.now });
  }
  if (r.now >= alertAt) await toPeople(r, d, 'not_accepted', 'alerted');
}

/** Подбирать уже некого: заявку взяли или она стала аварийной. */
export const over = (d: rows.DispatchRow) => d.taskStatus !== 'new' || d.emergency;

/** Один шаг подбора по заявке. Заявку уже взяли или она стала аварийной — подбор закрывается. */
export async function step(r: Round, d: rows.DispatchRow): Promise<void> {
  if (over(d)) return closeDispatch(r.db, r.orgId, null, d.taskId, 'closed');
  return d.state === 'offering' ? goOn(r, d) : begin(r, d);
}

/** Распределение выключили (в организации или у службы): предложения отзываются, заявка — человеку. */
export async function switchOff(r: Round, d: rows.DispatchRow): Promise<void> {
  await withdraw(r, d.taskId, 'switched_off', null);
  await toPeople(r, d, 'switched_off', 'manual');
}

/** Людей уже позвали, а теперь отказались все подходящие: взять самому больше нельзя, решает человек. */
async function lastDeclined(r: Round, d: rows.DispatchRow): Promise<void> {
  const declined = (await offers.offersOf(r.db, d.taskId, d.cycle)).filter((o) => o.status === 'declined').map((o) => o.personId);
  const need = await r.work(d.workTypeId);
  const able = (await r.workersIn(d.serviceId)).filter((w) => !whyUnfit(need, w, r.now));
  if (declined.length && able.every((w) => declined.includes(w.id))) await alert(r, d, 'all_declined');
}

/** Отказ или отзыв: сразу следующему подходящему, без ожидания таймера. Больше некому — позвать людей. */
export async function afterAnswer(r: Round, d: rows.DispatchRow): Promise<void> {
  if (d.state !== 'offering' && d.state !== 'alerted') return;
  if (d.state === 'alerted') return lastDeclined(r, d);
  const rules = await r.rulesOf(d.serviceId);
  const all = await offers.offersOf(r.db, d.taskId, d.cycle);
  const waiting = all.filter((o) => o.status === 'offered').length;
  const rest = await fresh(r, d, all.map((o) => o.personId));
  // Сначала те, у кого есть место под новое предложение; заявка важнее предела, если свободных нет.
  const next = [...rest.filter((w) => w.pending < rules.maxPending), ...rest.filter((w) => w.pending >= rules.maxPending)]
    .slice(0, d.widenedAt ? rest.length : Math.max(0, rules.count - waiting));
  if (next.length) return offerTo(r, d, next, 'next');
  if (waiting > 0) return;
  if (all.some((o) => o.status === 'declined')) return toPeople(r, d, 'all_declined', 'alerted');
  // Никто не отказывался, но взять уже некому: кончилась смена или отозвали специальность. Решаем как в начале подбора.
  await rows.startCycle(r.db, r.orgId, d.taskId, r.now, plus(r.now, MARGIN));
}

/**
 * Отозвать предложения у тех, кто больше не может взять заявку, и продолжить подбор, как после отказа.
 * Строка подбора и подбор организации уже заблокированы.
 */
export async function dropUnfit(r: Round, d: rows.DispatchRow): Promise<void> {
  const need = await r.work(d.workTypeId);
  const workers = await r.workersIn(d.serviceId);
  const gone = (await offers.offersOf(r.db, d.taskId, d.cycle))
    .filter((o) => o.status === 'offered' && whyUnfit(need, workers.find((w) => w.id === o.personId), r.now)).map((o) => o.personId);
  if (gone.length === 0) return;
  await withdraw(r, d.taskId, 'unfit', null, gone);
  await afterAnswer(r, d);
}

async function withdraw(r: Round, taskId: string, reason: string, actorId: string | null, only: string[] | null = null): Promise<void> {
  const personIds = await offers.withdrawOffers(r.db, taskId, only);
  if (personIds.length) await journal(r, taskId, 'offers_closed', { personIds, reason }, actorId);
}

/** Сотрудника отключают: его предложения отзываются сразу и насовсем. Следующему предложит фоновая проверка. */
export async function withdrawFrom(db: PoolClient, w: { orgId: string; actorId: string; personId: string }): Promise<void> {
  const round = new Round(db, w.orgId, new Date());
  for (const id of await offers.withdrawAllOf(db, w.personId)) {
    await journal(round, id, 'offers_closed', { personIds: [w.personId], reason: 'person_off' }, w.actorId);
  }
}

/** Подбор окончен: заявку приняли, назначили, отменили, она стала аварийной. Остальные предложения исчезают. */
export async function closeDispatch(db: PoolClient, orgId: string, actorId: string | null, taskId: string, reason: string): Promise<void> {
  const now = new Date();
  if (!(await rows.closeRow(db, taskId, now))) return;
  await withdraw(new Round(db, orgId, now), taskId, reason, actorId);
  await endSignals(db, taskId, reason);
}

/**
 * Заявка создана, передана или существенно изменилась. wanted — служба раздаёт предложениями: прежние
 * отзываются, подбор начинается заново (в новом подборе можно предложить и тому, кто отказался раньше).
 * Само предложение делает фоновая проверка через несколько секунд — приём обращения её не ждёт.
 */
export async function restartDispatch(db: PoolClient, orgId: string, actorId: string | null, taskId: string, wanted: boolean): Promise<void> {
  if (!wanted) return closeDispatch(db, orgId, actorId, taskId, 'changed');
  const now = new Date();
  await withdraw(new Round(db, orgId, now), taskId, 'changed', actorId);
  await endSignals(db, taskId, 'changed');
  await rows.startCycle(db, orgId, taskId, now, plus(now, MARGIN));
}
