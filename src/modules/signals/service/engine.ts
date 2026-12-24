// Ход одного сигнала: ступень за ступенью, пока кто-то не примет; после принятия — проверка, что дело сдвинулось.
import type { PoolClient } from 'pg';
import { lastActorOf, record } from '../../journal/index.ts';
import { absentNow } from '../../services/index.ts';
import { ruleOf, type SignalRule, type SignalRules, type SignalTarget } from '../../settings/index.ts';
import { reportAuthor } from '../../tasks/index.ts';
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

/** Что сделал человек и передача между людьми — в истории задачи; ступени и повторы — в журнале при самом сигнале. */
export function log(db: PoolClient, orgId: string, actorId: string | null, s: repo.SignalRow, action: string, details: object) {
  const own = s.taskId === null || action === 'signal_step' || action === 'signal_no_progress' || action === 'signal_moved';
  return record(db, {
    orgId, actorId, action: own ? `signals.${action.replace('signal_', '')}` : `tasks.${action}`,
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

/** Обращений прибавилось, а срок следующей ступени ещё не подошёл: сообщить той же ступени. Подъём по срокам от этого не откладывается. */
const again = (s: repo.SignalRow, now: Date): boolean => s.bumped && s.step >= 0 && s.nextAt > now;

/** Кому идти сейчас: нужная ступень, а если там никого нет — следующая, и так до конца порядка. */
async function plan(db: PoolClient, s: repo.SignalRow, rule: SignalRule, about: About, ctx: Ctx, wide: boolean, awake: boolean): Promise<Plan> {
  const last = rule.steps.length - 1;
  const repeating = s.step >= last;
  const from = Math.min(again(s, ctx.now) ? s.step : s.step + 1, last);
  const working = isWorkTime(ctx.rules, ctx.now) || awake;
  let noDuty = false;
  let night = false;
  for (let step = from; step <= last; step++) {
    // Повтор после последней ступени, а также когда приняли, но не сдвинули, — всем, до кого порядок уже дошёл.
    const to: SignalTarget[] = repeating || wide ? [...new Set(rule.steps.slice(0, step + 1).flatMap((x) => x.to))] : rule.steps[step]!.to;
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

/** Следующая ступень непринятого сигнала. Нет вообще никого — сигнал остаётся открытым и пробует снова. */
async function advance(db: PoolClient, s: repo.SignalRow, ctx: Ctx, wide = false): Promise<void> {
  const { about, urgent } = await aboutOf(db, s, ctx.now);
  const rule = ruleOf(ctx.rules, s.kind, urgent);
  const p = await plan(db, s, rule, about, ctx, wide, wakes(s.kind, urgent));
  const repeat = again(s, ctx.now);
  if ('wait' in p) return repo.postpone(db, s.id, repeat ? s.nextAt : p.wait);
  const nextAt = repeat && p.step === s.step ? s.nextAt : dueAfter(rule, p.step, ctx.now);
  const round = await repo.saveStep(db, s.id, { step: p.step, nextAt, noDuty: p.noDuty, unreached: p.unreached });
  await addRecipients(db, ctx.orgId, s.id, p.step, round, p.people, ctx.now);
  await log(db, ctx.orgId, null, s, 'signal_step', {
    step: p.step, round, noDuty: p.noDuty, unreached: p.unreached, to: p.people.map((x) => ({ personId: x.personId, reason: x.reason })),
  });
}

/** Принявший больше не может заниматься: смена кончилась или его отметили отсутствующим. */
async function lostOwner(db: PoolClient, s: repo.SignalRow, now: Date): Promise<boolean> {
  const id = s.acceptedBy!;
  if ((await absentNow(db, [id], now.toISOString())).has(id)) return true;
  return s.acceptedOnDuty && !(await onShift(db, [id], now)).has(id);
}

/** Снова открыть: передача (с первой ступени) или дело не сдвинулось (со следующей). Разбор темы тоже освобождается. */
export async function openAgain(db: PoolClient, s: repo.SignalRow, ctx: Ctx, why: 'handover' | 'no_progress' | 'released', actorId: string | null = null): Promise<void> {
  const from = s.acceptedBy;
  await repo.reopen(db, s.id, why === 'no_progress' ? null : from, why !== 'no_progress', ctx.now);
  if (s.kind === 'unclassified' && s.taskId) await dropTriage(db, s.taskId);
  await log(db, ctx.orgId, actorId, s, why === 'released' ? 'signal_released' : why === 'handover' ? 'signal_handover' : 'signal_no_progress', { personId: from });
}

async function control(db: PoolClient, s: repo.SignalRow, ctx: Ctx): Promise<boolean> {
  if (await lostOwner(db, s, ctx.now)) {
    await openAgain(db, s, ctx, 'handover');
    return true;
  }
  if (s.bumped) {
    const round = await repo.nextRound(db, s.id);
    await addRecipients(db, ctx.orgId, s.id, Math.max(s.step, 0), round, [{ personId: s.acceptedBy!, reason: 'person' }], ctx.now);
  }
  if (s.nextAt > ctx.now) return false;
  const { urgent } = await aboutOf(db, s, ctx.now);
  const minutes = ruleOf(ctx.rules, s.kind, urgent).controlMinutes;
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

/** Разобрать один сигнал под блокировкой. */
export async function advanceSignal(db: PoolClient, s: repo.SignalRow, ctx: Ctx): Promise<void> {
  if (!s.acceptedBy) return advance(db, s, ctx);
  if (await control(db, s, ctx)) await advance(db, (await repo.lockSignal(db, s.id))!, ctx, true);
}
