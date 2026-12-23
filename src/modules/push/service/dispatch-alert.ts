// Подбору исполнителя нужен человек: кому сообщить. Одно событие журнала — одно уведомление каждому.
import type { PoolClient } from 'pg';
import { peopleWithRole, staffOfService } from '../../people/index.ts';
import { absentNow, onShiftOf } from '../../services/index.ts';
import type { Delivery } from './audience.ts';

const TITLES: Record<string, string> = {
  not_accepted: 'Никто не принял заявку', all_declined: 'Все отказались от заявки', no_candidates: 'Некому отдать заявку',
  due_before_shift: 'Срок истечёт до начала смены, заявка',
};
/** Касается только диспетчера: график не заполнен — распределяет он; срок до смены — предупреждение дежурному. */
const DISPATCHER_ONLY = ['no_schedule', 'due_before_shift'];

async function present(db: PoolClient, people: string[]): Promise<string[]> {
  const absent = await absentNow(db, people);
  return people.filter((p) => !absent.has(p));
}

/** Дежурный диспетчер; на смене никого — всем доступным. */
async function dispatchers(db: PoolClient): Promise<string[]> {
  const all = (await peopleWithRole(db, 'dispatcher')).map((p) => p.id);
  const here = await present(db, all);
  const onShift = await onShiftOf(db, here, new Date().toISOString());
  return onShift.length ? onShift : here.length ? here : all;
}

/** Ответственный службы: начальник, без него — мастер. */
async function responsible(db: PoolClient, serviceId: string): Promise<string[]> {
  const staff = await staffOfService(db, serviceId);
  const by = (pos: string) => staff.filter((p) => p.position === pos).map((p) => p.id);
  const chiefs = await present(db, by('chief'));
  return chiefs.length ? chiefs : present(db, by('master'));
}

export async function alertDelivery(db: PoolClient, serviceId: string, reason: string): Promise<Delivery> {
  const to = await dispatchers(db);
  if (!DISPATCHER_ONLY.includes(reason)) to.push(...(await responsible(db, serviceId)));
  return { kind: 'escalated', to, title: TITLES[reason] ?? 'Назначьте исполнителя, заявка' };
}
