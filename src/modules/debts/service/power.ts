// Отключение и подключение электроэнергии должникам: выдача задачи электромонтёру. Без ФИО и номера счёта.
import type { PoolClient } from 'pg';
import { notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { checkNotice, createPowerTask, markPowerEntered, POWER_ACTIONS, type PowerKind } from '../../tasks/index.ts';
import { accountById, jobs } from '../repo/power.ts';

export interface PowerJobInput {
  kind: PowerKind;
  accountId: string;
  noticeDeliveredOn?: string;
  noticeMethod?: string;
}

const money = (n: number) => `${new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ₽`;
const ru = (d: string) => d.split('-').reverse().join('.');

function describe(kind: PowerKind, a: { amount: number; months: number; powerOffSince: string | null }, notice?: string): string {
  const lines = [`${POWER_ACTIONS[kind]}.`];
  if (a.amount > 0) lines.push(`Долг на день выдачи: ${money(a.amount)}, месяцев: ${a.months}.`);
  if (kind === 'cutoff') {
    lines.push(`Уведомление доставлено ${ru(notice!)}. В отчёте укажите показания счётчика и номер пломбы.`);
  } else {
    if (a.powerOffSince) lines.push(`По учётной системе отключено с ${ru(a.powerOffSince)}.`);
    lines.push('В отчёте укажите показания счётчика.');
  }
  lines.push('Жителю сообщения не отправляются.');
  return lines.join('\n');
}

export async function issue(db: PoolClient, me: Principal, input: PowerJobInput) {
  const a = await accountById(db, input.accountId);
  if (!a) throw notFound();
  const cutoff = input.kind === 'cutoff';
  if (cutoff) checkNotice(input.noticeDeliveredOn, input.noticeMethod);
  const flat = a.premise && /^кв/i.test(a.premise.trim()) ? a.premise.trim() : a.premise ? `кв. ${a.premise}` : null;
  const address = flat ? `${a.address}, ${flat}` : a.address;
  return createPowerTask(db, me, {
    kind: input.kind, accountId: a.id, houseId: a.houseId, address, serviceId: a.serviceId, debt: a.amount, months: a.months,
    powerOffSince: a.powerOffSince, noticeDeliveredOn: cutoff ? input.noticeDeliveredOn! : null,
    noticeMethod: cutoff ? input.noticeMethod! : null, description: describe(input.kind, a, input.noticeDeliveredOn),
  });
}

export async function entered(db: PoolClient, me: Principal, taskId: string) {
  await markPowerEntered(db, me, taskId);
  return (await jobs(db, { state: 'all', limit: 1, offset: 0, taskId })).items[0];
}
