// Обращение по дому, где ремонт ведём не мы: дать контакты организации или передать ей (решение владельца 23.12.2026).
// Два разных результата; выполненным ремонтом не считается ни один. На нашем доме передача заявку не закрывает (partner-work.ts).
import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import { contactsForHouse, houseStanding, mayGiveContacts, servingAt } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { contactReady, getPartner, type Partner } from '../../partners/index.ts';
import type { Principal } from '../../rights/index.ts';
import { insertReferral } from '../repo/referrals.ts';
import * as repo from '../repo/tasks.ts';
import { lockVisible } from './actions.ts';
import { ensure } from './access.ts';
import { ensureNoDangerSaid, ensureNoEmergency } from './danger.ts';
import { closeDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { closeOpen } from './handover-note.ts';
import { giveToPartner } from './partner-work.ts';
import { nextStatus } from './rules.ts';
import { settleWait } from './wait-end.ts';

export interface ReferralInput {
  kind: 'contacts' | 'passed';
  partnerId: string;
  acceptedBy?: string;
  acceptedAt?: string;
  note?: string;
  expectedVersion?: number;
}

const RESOLUTION = { contacts: 'contacts_given', passed: 'passed_to_partner' } as const;

/** Передать можно только по действующей договорённости с передачей — на этот дом и вид работ. true — дом не наш, обращение уходит совсем. */
async function checkAgreement(db: PoolClient, task: repo.Task, partnerId: string): Promise<boolean> {
  const house = task.address.houseId ? await houseStanding(db, task.address.houseId) : null;
  const list = house ? await servingAt(db, house, task.workTypeId) : [];
  if (!list.some((a) => a.partnerId === partnerId && a.performer === 'partner' && a.referralAllowed && !a.emergencyOnly)) {
    throw conflict('Нет действующей договорённости о передаче обращений по этому дому и виду работ', 'no_agreement');
  }
  return house?.kind === 'foreign';
}

/** Когда приняли: не в будущем и не раньше самого обращения. */
function acceptedAt(task: repo.Task, i: ReferralInput): string {
  const at = i.acceptedAt ? new Date(i.acceptedAt) : new Date();
  if (at.getTime() > Date.now() + 60_000) throw badRequest('Время приёма не может быть в будущем');
  if (at < new Date(task.receivedAt)) throw badRequest('Обращение не могли принять раньше, чем оно поступило');
  return at.toISOString();
}

async function close(db: PoolClient, w: { orgId: string; actorId: string | null; by: string | null }, task: repo.Task, partner: Partner, i: ReferralInput) {
  // Любое закрытие: пока авария идёт, её заканчивает человек в сигнале.
  await ensureNoEmergency(db, task.id);
  await ensureNoDangerSaid(db, task, i.note);
  const passed = i.kind === 'passed';
  const status = nextStatus('resolve', task.status);
  const note = i.note?.trim() || null;
  await repo.updateTask(db, task.id, { status, resolution: RESOLUTION[i.kind], resultNote: note, closed: true, needsAttention: false });
  await settleWait(db, task, { status }, w.actorId);
  await insertReferral(db, {
    taskId: task.id, orgId: w.orgId, kind: i.kind, partnerId: partner.id, phone: partner.phone, hours: partner.hours,
    acceptedBy: passed ? i.acceptedBy!.trim() : null, acceptedAt: passed ? acceptedAt(task, i) : null, note, by: w.by,
  });
  // Кто принял — в карточке; в журнал имя чужого сотрудника не пишется.
  const details = { from: task.status, to: status, assigneeId: task.assigneeId, resolution: RESOLUTION[i.kind], partnerId: partner.id };
  await record(db, { orgId: w.orgId, actorId: w.actorId, action: 'tasks.referral', objectType: 'task', objectId: task.id, details });
  if (task.status === 'new') await closeDispatch(db, w.orgId, w.actorId, task.id, 'referral');
  await closeOpen(db, { orgId: w.orgId, userId: w.actorId }, task.id);
}

export async function refer(db: PoolClient, me: Principal, id: string, i: ReferralInput): Promise<repo.Task> {
  const task = await lockVisible(db, me, id, i.expectedVersion);
  ensure(me, 'tasks.resolve', task);
  if (task.quiet) throw conflict('Задача из прошлого — только учёт: её можно отменить, но не передать', 'quiet_task');
  if (i.kind === 'contacts') nextStatus('resolve', task.status);
  if (isUrgent(task)) throw conflict('Возможная авария: её ведут по аварийному порядку, отдать другой организации нельзя', 'emergency_task');
  const partner = await getPartner(db, i.partnerId);
  if (!partner?.active) throw badRequest('Организация не найдена или в архиве');
  if (i.kind === 'contacts' && !contactReady(partner)) throw conflict('Телефон организации не заполнен или не проверен', 'contact_not_checked');
  const houseId = task.address.houseId;
  if (i.kind === 'contacts' && houseId && !(await mayGiveContacts(db, houseId, task.workTypeId, partner.id))) {
    throw conflict('Дом наш: заявку выполняет наш участок. Определите ЖЭУ и передайте заявку туда', 'own_house');
  }
  if (i.kind === 'passed') {
    if (!i.acceptedBy?.trim()) throw badRequest('Укажите, кто принял обращение');
    if (!(await checkAgreement(db, task, partner.id))) {
      // Дом наш или неясно чей: заявка открыта, пока сделанное не проверит наш сотрудник.
      await giveToPartner(db, me, task, { partnerId: partner.id, acceptedBy: i.acceptedBy.trim(), acceptedAt: acceptedAt(task, i), note: i.note?.trim() || null });
      return (await repo.getTask(db, id))!;
    }
  }
  await close(db, { orgId: me.orgId, actorId: me.userId, by: me.userId }, task, partner, i);
  return (await repo.getTask(db, id))!;
}

export interface GivenContacts {
  title: string;
  phone: string;
  hours: string | null;
}

/** Бот сам дал жителю контакты. null — давать нечего или нельзя (авария, телефон не проверен, ждёт проверки отключения): заявка остаётся у диспетчера. */
export async function giveContacts(db: PoolClient, orgId: string, actorId: string, taskId: string): Promise<GivenContacts | null> {
  const task = await repo.getTaskForUpdate(db, taskId);
  if (!task || task.status !== 'new' || isUrgent(task) || task.outage || !task.address.houseId) return null;
  const partner = await contactsForHouse(db, task.address.houseId, task.workTypeId);
  if (!partner) return null;
  await close(db, { orgId, actorId, by: null }, task, partner, { kind: 'contacts', partnerId: partner.id });
  return { title: partner.title, phone: partner.phone!, hours: partner.hours };
}
