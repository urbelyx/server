// Аварийную заявку передали в другую службу. Порядок не начинается заново, но новая служба узнаёт сразу, даже если сигнал уже
// принял диспетчер; приём того, кто заявкой больше не распоряжается, снимается. Так же сразу узнают место, если его раньше не было.
import type { PoolClient } from 'pg';
import { peopleWithRole } from '../../people/index.ts';
import { holdersOf } from '../../services/index.ts';
import { ruleOf, type SignalTarget } from '../../settings/index.ts';
import { dropAcceptance, extraRound, lockMoved, type Moved } from '../repo/moved.ts';
import { addRecipients, calledSoFar, type Recipient } from '../repo/recipients.ts';
import type { SignalRow } from '../repo/signals.ts';
import { servicesOfGroup } from '../repo/sweep.ts';
import { dueAfter } from './clock.ts';
import { log, type Ctx } from './engine.ts';
import { find, reserve, type About } from './who.ts';

/** Распоряжается ли принявший хоть одной заявкой аварии: диспетчер — всегда, начальник — пока она в его службе. Директор следит за всеми. */
async function stillInCharge(db: PoolClient, s: SignalRow, at: Date): Promise<boolean> {
  if ((await peopleWithRole(db, 'director')).some((p) => p.id === s.acceptedBy)) return true;
  for (const id of await servicesOfGroup(db, s.subjectId)) {
    if ((await holdersOf(db, 'tasks.assign', id, at.toISOString())).some((p) => p.personId === s.acceptedBy)) return true;
  }
  return false;
}

/** Начальник и заместители новой службы, кроме самого передавшего; кроме него никого — мастера; нет и их — он сам или резерв. */
async function newService(db: PoolClient, serviceId: string, m: Moved, at: Date): Promise<Recipient[]> {
  const about: About = { kind: 'emergency', serviceIds: [serviceId], personIds: [], authorIds: [], at };
  const leads = (await find(db, ['chief', 'deputy'], about, false)).people;
  const others = (list: Recipient[]) => list.filter((p) => !m.actorIds.includes(p.personId));
  if (others(leads).length) return others(leads);
  const masters = others((await find(db, ['master'], about, false)).people);
  if (masters.length) return masters;
  return leads.length ? leads : reserve(db, about);
}

async function onDuty(db: PoolClient, m: Moved, at: Date): Promise<Recipient[]> {
  const target: SignalTarget[] = ['duty_dispatcher'];
  const { people } = await find(db, target, { kind: 'emergency', serviceIds: [], personIds: [], authorIds: [], at }, false);
  return people.filter((p) => !m.actorIds.includes(p.personId));
}

/** Сигнал звал «адрес не подтверждён», а теперь адрес есть: принявшему, а пока никто не принял — всем, кого уже позвали. */
async function whoWaitsForPlace(db: PoolClient, m: Moved, acceptedBy: string | null): Promise<Recipient[]> {
  const people: Recipient[] = acceptedBy ? [{ personId: acceptedBy, reason: 'person' }] : await calledSoFar(db, m.signal.id);
  return people.filter((p) => !m.actorIds.includes(p.personId));
}

async function follow(db: PoolClient, m: Moved, ctx: Ctx): Promise<void> {
  const s = m.signal;
  const people: Recipient[] = [];
  // Сигнал ещё никому не ушёл — первая ступень сама позовёт нынешние службы.
  if (s.step >= 0) {
    const dropped = s.acceptedBy !== null && m.serviceIds.length > 0 && !(await stillInCharge(db, s, ctx.now));
    if (dropped) {
      await dropAcceptance(db, s.id, dueAfter(ruleOf(ctx.rules, s.kind), s.step, ctx.now));
      await log(db, ctx.orgId, null, s, 'signal_handover', { personId: s.acceptedBy });
    }
    if (m.placed) people.push(...(await whoWaitsForPlace(db, m, dropped ? null : s.acceptedBy)));
    for (const id of m.serviceIds) people.push(...(await newService(db, id, m, ctx.now)));
    if (dropped) people.push(...(await onDuty(db, m, ctx.now)));
  }
  const to = [...new Map(people.map((p) => [p.personId, p])).values()];
  const round = to.length ? await extraRound(db, s.id) : s.round;
  if (to.length) {
    // Позже отметки о приёме: такое обращение приём диспетчером не гасит (repo/recipients.ts, claimTodo).
    const at = new Date(Math.max(ctx.now.getTime(), (s.acceptedAt?.getTime() ?? 0) + 1));
    await addRecipients(db, ctx.orgId, s.id, s.step, round, to, at);
  }
  await log(db, ctx.orgId, null, s, 'signal_moved', { entryIds: m.entryIds, serviceIds: m.serviceIds, to, round, ...(m.placed && to.length ? { news: true } : {}) });
}

export async function followMoved(db: PoolClient, ctx: Ctx): Promise<void> {
  for (const m of await lockMoved(db)) await follow(db, m, ctx);
}
