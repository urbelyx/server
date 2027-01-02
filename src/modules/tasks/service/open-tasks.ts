// Что исполнитель может взять: предложенное и свободное. Одни и те же условия — для списка и для самого взятия.
import type { PoolClient } from 'pg';
import { conflict, HttpError } from '../../../http/errors.ts';
import { titlesOfSpecialties } from '../../people/index.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { myOffers, queueOf, type Brief, type Hidden, type MyOffer, type OpenTask, type OpenTaskRow } from '../repo/brief.ts';
import { getDispatchForUpdate } from '../repo/dispatch.ts';
import { offersOf } from '../repo/offers.ts';
import type { Task } from '../repo/tasks.ts';
import { Round } from './dispatch.ts';
import { markedAway, outsideDispatch, selfTakeBar, whyUnfit, type Unfit } from './dispatch-rules.ts';

/** Больше за раз не показываем: общее число — отдельно. */
const OPEN_LIMIT = 200;

const UNFIT: Record<Unfit, string> = {
  not_in_service: 'Вы больше не состоите в службе этой заявки',
  not_qualified: 'Для этой заявки нужна другая специальность',
  off_shift: 'Ваша смена сейчас не идёт',
  unavailable: 'Вы отмечены отсутствующим или «не на связи»',
};
const BAR: Record<NonNullable<ReturnType<typeof selfTakeBar>>, string> = {
  offers_active: 'Заявку сейчас предлагают исполнителям — примите своё предложение',
  manual_only: 'Исполнителя этой заявки назначает начальник или диспетчер',
  too_early: 'Для заявки ещё подбирают исполнителя. Попробуйте позже',
};

/** Человек сейчас не может взять эту заявку. */
export class UnfitError extends HttpError {
  constructor(why: Unfit) {
    super(409, why, UNFIT[why]);
  }
}

/** Могу ли я взять эту работу сейчас: специальность, смена, отпуск, «не на связи» — по нынешним данным. */
export async function unfitNow(round: Round, me: Principal, t: { serviceId: string; workTypeId: string | null }): Promise<Unfit | null> {
  const worker = (await round.workersIn(t.serviceId)).find((w) => w.id === me.userId);
  return whyUnfit(await round.work(t.workTypeId), worker, round.now);
}

const awayNow = async (round: Round, me: Principal, serviceId: string): Promise<boolean> =>
  markedAway((await round.workersIn(serviceId)).find((w) => w.id === me.userId), round.now);

/** Взять без предложения: условия подбора под блокировкой заявки. Кто вправе назначать, назначает и себя. */
export async function ensureSelfTake(db: PoolClient, me: Principal, task: Task): Promise<void> {
  const round = new Round(db, me.orgId, new Date());
  // Служба раздаёт не предложениями: график и специальность могут быть не заполнены, но отсутствующий не берёт нигде (решение владельца 23.12).
  if (outsideDispatch(task)) {
    if (await awayNow(round, me, task.serviceId)) throw new UnfitError('unavailable');
    return;
  }
  const d = (await getDispatchForUpdate(db, task.id))!;
  const bar = selfTakeBar(d, (await round.rulesOf(task.serviceId)).alertMinutes, round.now);
  if (bar === 'offers_active') throw conflict(BAR[bar], bar);
  if (allowsService(me, 'tasks.assign', task.serviceId)) return;
  if (bar) throw conflict(BAR[bar], bar);
  const mine = (await offersOf(db, task.id, d.cycle)).find((o) => o.personId === me.userId);
  if (mine?.status === 'declined') throw conflict('Вы уже отказались от этой заявки', 'offer_declined');
  const why = await unfitNow(round, me, task);
  if (why) throw new UnfitError(why);
}

async function free(round: Round, me: Principal, t: OpenTaskRow): Promise<boolean> {
  if (outsideDispatch(t)) return !(await awayNow(round, me, t.serviceId));
  const alertMinutes = (await round.rulesOf(t.serviceId)).alertMinutes;
  if (t.declined || selfTakeBar({ ...t.dispatch!, startedAt: t.startedAt! }, alertMinutes, round.now)) return false;
  return (await unfitNow(round, me, t)) === null;
}

type Shown<T> = T & { categories: string[] };
/** Наружу — только названные поля: новое поле запроса само в ответ не попадёт. */
const shown = (t: Brief & Hidden): Shown<Brief> => ({
  taskId: t.taskId, number: t.number, title: t.title, detail: t.detail, note: t.note, categories: titlesOfSpecialties(t.specialties), urgency: t.urgency,
  serviceName: t.serviceName, address: t.address, dueAt: t.dueAt, complexity: t.complexity,
});

export interface Mine { items: Shown<MyOffer>[]; open: Shown<OpenTask>[]; openTotal: number }

/** Мои предложения и заявки, которые я могу взять сам, — только то, что можно принять сейчас. */
export async function mine(db: PoolClient, me: Principal): Promise<Mine> {
  const round = new Round(db, me.orgId, new Date());
  const items: Mine['items'] = [];
  for (const o of await myOffers(db, me.userId)) {
    if (!(await unfitNow(round, me, o))) {
      items.push({ ...shown(o), id: o.id, offeredAt: o.offeredAt, expiresAt: o.expiresAt, expired: o.expired });
    }
  }
  const open: Mine['open'] = [];
  for (const t of await queueOf(db, me.userId, me.memberships.map((m) => m.serviceId))) {
    if (await free(round, me, t)) open.push({ ...shown(t), version: t.version });
  }
  return { items, open: open.slice(0, OPEN_LIMIT), openTotal: open.length };
}
