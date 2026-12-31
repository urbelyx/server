// Ход одного сигнала: ступень за ступенью, пока кто-то не примет; после принятия — проверка, что дело сдвинулось.
import type { PoolClient } from 'pg';
import { lastActorOf, record, type JournalStep } from '../../journal/index.ts';
import { absentNow } from '../../services/index.ts';
import { ruleOf, type SignalRule, type SignalRules, type SignalTarget } from '../../settings/index.ts';
import { reportAuthor } from '../../tasks/index.ts';
import { answered, lastHandsOn, takeNews, unansweredSince } from '../repo/news.ts';
import { addRecipients, type Recipient } from '../repo/recipients.ts';
import { onShift } from '../repo/shifts.ts';
import * as repo from '../repo/signals.ts';
import { factsOf, isMoving, servicesOfGroup } from '../repo/sweep.ts';
import { dropTriage } from '../repo/triage.ts';
import { dueAfter, isWorkTime, nextWorkTime, plus } from './clock.ts';
import { find, reserve, wakes, type About } from './who.ts';

/** Личный сигнал вне смены человека: проверить снова через четверть часа. */
const RECHECK_MINUTES = 15;

export interface Ctx {
  orgId: string;
  rules: SignalRules;
  now: Date;
}

/** Шаги самого сигнала: в истории задачи их нет. */
const OWN_STEPS = ['signal_step', 'signal_no_progress', 'signal_moved', 'signal_worse'] as const;
type OwnStep = (typeof OWN_STEPS)[number];
type SignalStep = OwnStep | Extract<JournalStep<'tasks.'>, JournalStep<'signals.'> | `signal_${string}`>;
const isOwn = (a: SignalStep): a is OwnStep => (OWN_STEPS as readonly string[]).includes(a);
type Bare<A extends string> = A extends `signal_${infer S}` ? S : A;
const bare = <A extends SignalStep>(a: A) => a.replace('signal_', '') as Bare<A>;

/** Что сделал человек и передача между людьми — в истории задачи; ступени и повторы — в журнале при самом сигнале. */
export function log(db: PoolClient, orgId: string, actorId: string | null, s: repo.SignalRow, action: SignalStep, details: object) {
  const own = s.taskId === null || isOwn(action);
  return record(db, {
    orgId, actorId, action: s.taskId === null || isOwn(action) ? `signals.${bare(action)}` : `tasks.${action}`,
    objectType: own ? 'signal' : 'task', objectId: own ? s.id : s.taskId, details: { signalId: s.id, kind: s.kind, ...details },
  });
}

/** Кому решать нельзя: исполнителю и тому, кто отметил работу выполненной, а по отчёту с телефона — его автору. То же правило, что у самой приёмки. */
async function authorsOf(db: PoolClient, s: repo.SignalRow, assigneeId: string | null): Promise<string[]> {
  if (!s.taskId || (s.kind !== 'review' && s.kind !== 'report_review')) return [];
  // Предмет сигнала о разборе — сам отчёт.
  const doer = s.kind === 'report_review' ? await reportAuthor(db, s.subjectId) : await lastActorOf(db, 'task', s.taskId, 'tasks.complete');
  return [assigneeId, doer].filter((id): id is string => id !== null);
}

async function aboutOf(db: PoolClient, s: repo.SignalRow, now: Date): Promise<{ about: About; urgent: boolean }> {
  const facts = await factsOf(db, s.taskId);
  const group = s.kind === 'emergency' ? await servicesOfGroup(db, s.subjectId) : [];
  const about = { kind: s.kind, serviceIds: group.length ? group : [s.serviceId], personIds: s.personIds, authorIds: await authorsOf(db, s, facts.assigneeId), at: now };
  return { about, urgent: facts.urgent };
}

/** Нерабочее время: ждём утра, но проверяем чаще — вдруг кто-то заступил на смену. */
function quietUntil(ctx: Ctx): Date {
  const [morning, soon] = [nextWorkTime(ctx.rules, ctx.now), plus(ctx.now, RECHECK_MINUTES)];
  return morning < soon ? morning : soon;
}

type Plan =
  | { wait: Date }
  | { step: number; people: Recipient[]; noDuty: boolean; unreached: boolean };

interface How {
  /** Звать всех, до кого порядок уже дошёл, а не только нужную ступень. */
  wide?: boolean;
  /** Зовём, потому что появилось новое: об этом скажет и уведомление. */
  news?: boolean;
  /** Срок следующей ступени ещё не подошёл, но появилось новое: сообщить на той же ступени. Подъём по срокам от этого не откладывается. */
  same?: boolean;
}

/** Кому идти сейчас: нужная ступень, а если там никого нет — следующая, и так до конца порядка. */
async function plan(db: PoolClient, s: repo.SignalRow, rule: SignalRule, about: About, ctx: Ctx, how: How & { awake: boolean }): Promise<Plan> {
  const last = rule.steps.length - 1;
  const repeating = s.step >= last;
  const from = Math.min(how.same ? Math.max(s.step, 0) : s.step + 1, last);
  const working = isWorkTime(ctx.rules, ctx.now) || how.awake;
  let noDuty = false;
  let night = false;
  for (let step = from; step <= last; step++) {
    // Повтор после последней ступени, стало хуже, приняли и не сдвинули — всем, до кого порядок уже дошёл.
    const to: SignalTarget[] = repeating || how.wide ? [...new Set(rule.steps.slice(0, step + 1).flatMap((x) => x.to))] : rule.steps[step]!.to;
    const quiet = !working && !rule.steps[step]!.anyTime && s.kind !== 'report_confirm';
    const found = await find(db, to, about, quiet);
    noDuty ||= found.noDuty;
    // Своему прежнему хозяину переданный сигнал не возвращается, если есть кому ещё.
    const others = found.people.filter((p) => p.personId !== s.handoverFrom);
    const people = others.length ? others : found.people;
    if (people.length) return { step, people, noDuty, unreached: false };
    // Ночью никого на смене: люди есть, просто ещё не рабочее время — дальше порядок не бежит.
    if (quiet && (await find(db, to, about, false)).people.length) { night = true; break; }
  }
  const later = quietUntil(ctx);
  if (night) return { wait: later };
  if (s.kind === 'report_confirm') return { wait: plus(ctx.now, RECHECK_MINUTES) };
  if (!working && s.kind !== 'emergency') return { wait: later };
  return { step: last, people: await reserve(db, about), noDuty, unreached: true };
}

const sooner = (a: Date, b: Date) => (a < b ? a : b);

/** Следующая ступень непринятого сигнала или ещё раз та же. Нет вообще никого — сигнал остаётся открытым и пробует снова. */
async function advance(db: PoolClient, s: repo.SignalRow, ctx: Ctx, how: How = {}): Promise<void> {
  const { about, urgent } = await aboutOf(db, s, ctx.now);
  const rule = ruleOf(ctx.rules, s.kind, urgent);
  const p = await plan(db, s, rule, about, ctx, { ...how, awake: wakes(s.kind, urgent) });
  if ('wait' in p) return repo.postpone(db, s.id, p.wait);
  const due = dueAfter(rule, p.step, ctx.now);
  // Срок, который уже идёт, новое только сокращает.
  const nextAt = how.same && p.step === Math.max(s.step, 0) && s.nextAt > ctx.now ? sooner(s.nextAt, due) : due;
  const round = await repo.saveStep(db, s.id, { step: p.step, nextAt, noDuty: p.noDuty, unreached: p.unreached });
  await addRecipients(db, ctx.orgId, s.id, p.step, round, p.people, ctx.now);
  await log(db, ctx.orgId, null, s, 'signal_step', {
    step: p.step, round, noDuty: p.noDuty, unreached: p.unreached, to: p.people.map((x) => ({ personId: x.personId, reason: x.reason })),
    ...(how.news ? { news: true } : {}),
  });
}

/** Принявший больше не может заниматься: смена кончилась или его отметили отсутствующим. */
async function lostOwner(db: PoolClient, s: repo.SignalRow, now: Date): Promise<boolean> {
  const id = s.acceptedBy!;
  if ((await absentNow(db, [id], now.toISOString())).has(id)) return true;
  return s.acceptedOnDuty && !(await onShift(db, [id], now)).has(id);
}

type Why = 'handover' | 'no_progress' | 'released' | 'worse';
const REOPENED: Record<Why, SignalStep> = {
  handover: 'signal_handover', no_progress: 'signal_no_progress', released: 'signal_released', worse: 'signal_worse',
};

/**
 * Снова открыть: передача (с первой ступени), дело не сдвинулось (со следующей) или стало хуже (на той же, а идущий срок остаётся).
 * Разбор темы тоже освобождается.
 */
export async function openAgain(db: PoolClient, s: repo.SignalRow, ctx: Ctx, why: Why, actorId: string | null = null): Promise<void> {
  const passed = why === 'handover' || why === 'released';
  await repo.reopen(db, s.id, passed ? s.acceptedBy : null, passed, why === 'worse' ? s.nextAt : ctx.now);
  if (s.kind === 'unclassified' && s.taskId) await dropTriage(db, s.taskId);
  await log(db, ctx.orgId, actorId, s, REOPENED[why], { personId: s.acceptedBy });
}

/**
 * Житель повторил, а сотрудники с тех пор ничего не сделали: срок ответа идёт от первого такого сообщения, и новые его не отодвигают.
 * Подтверждённую аварию повторы не торопят: о ней человек уже решил.
 */
async function ignored(db: PoolClient, s: repo.SignalRow, minutes: number, now: Date): Promise<boolean> {
  if (s.kind !== 'emergency' || s.confirmedAt) return false;
  const since = await unansweredSince(db, s.subjectId);
  if (!since || plus(since, minutes) > now) return false;
  const done = await lastHandsOn(db, s.subjectId, since);
  if (!done) return true;
  await answered(db, s.subjectId, done);
  return false;
}

/** true — принявший не справляется или ушёл, сигнал снова открыт. */
async function control(db: PoolClient, s: repo.SignalRow, ctx: Ctx, repeated: boolean): Promise<boolean> {
  if (await lostOwner(db, s, ctx.now)) {
    await openAgain(db, s, ctx, 'handover');
    return true;
  }
  if (repeated) {
    const [round, step] = [await repo.nextRound(db, s.id), Math.max(s.step, 0)];
    const to: Recipient[] = [{ personId: s.acceptedBy!, reason: 'person' }];
    await addRecipients(db, ctx.orgId, s.id, step, round, to, ctx.now);
    await log(db, ctx.orgId, null, s, 'signal_step', { step, round, to, news: true });
  } else if (s.bumped) await repo.calm(db, s.id);
  const due = s.nextAt <= ctx.now;
  if (!due && s.kind !== 'emergency') return false;
  const { urgent } = await factsOf(db, s.taskId);
  const minutes = ruleOf(ctx.rules, s.kind, urgent).controlMinutes;
  if (await ignored(db, s, minutes, ctx.now)) {
    await openAgain(db, s, ctx, 'no_progress');
    return true;
  }
  if (!due) return false;
  const onDuty = (await onShift(db, [s.acceptedBy!], ctx.now)).size > 0;
  if (s.kind !== 'emergency' && !onDuty && !isWorkTime(ctx.rules, ctx.now)) {
    await repo.postpone(db, s.id, nextWorkTime(ctx.rules, ctx.now));
    return false;
  }
  if (await isMoving(db, s, plus(s.nextAt, -minutes))) {
    await repo.postpone(db, s.id, plus(ctx.now, minutes));
    return false;
  }
  await openAgain(db, s, ctx, 'no_progress');
  return true;
}

const again = async (db: PoolClient, s: repo.SignalRow, ctx: Ctx, how: How) => advance(db, (await repo.lockSignal(db, s.id))!, ctx, how);

/**
 * Разобрать один сигнал под блокировкой. Новая опасность или стало хуже — сразу зовём всех, до кого порядок уже дошёл, и приём снимается:
 * принять заново должен тот, кто об этом уже знает. Простой повтор никого не будит, о нём узнаёт только принявший.
 */
export async function advanceSignal(db: PoolClient, s: repo.SignalRow, ctx: Ctx): Promise<void> {
  const news = s.kind === 'emergency' ? await takeNews(db, s.subjectId) : null;
  const worse = news === 'alert';
  if (s.acceptedBy && worse) {
    await openAgain(db, s, ctx, 'worse');
    return again(db, s, ctx, { wide: true, same: true, news: true });
  }
  if (s.acceptedBy) {
    if (await control(db, s, ctx, news === 'repeat')) await again(db, s, ctx, { wide: true });
    return;
  }
  const due = s.step < 0 || s.nextAt <= ctx.now;
  if (due || worse) return advance(db, s, ctx, { wide: worse, same: !due, news: worse });
  await repo.calm(db, s.id);
}
