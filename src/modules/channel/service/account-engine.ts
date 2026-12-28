// «Мой лицевой счёт» в боте: проверка личности и сводка. Работает только с галочкой организации residentAccounts.
// Номер телефона — только кнопкой мессенджера (набранный руками не годится для проверки личности).
import { flatText } from '../../hazard/index.ts';
import type { AccountSummary } from '../repo/account-summary.ts';
import { onReadingButton, onReadingText, RD } from './account-readings.ts';
import { parseAccountNumber, parseAmount } from './account-check.ts';
import { B, btn, menu, reply } from './replies.ts';
import type { DialogState, Outcome, Ports, Reply, Resident } from './types.ts';

export const ACC = {
  open: btn('Мой лицевой счёт', 'acc'),
  start: btn('Пройти проверку', 'acc:start'),
  unlink: btn('Отвязать счёт', 'acc:unlink'),
  another: btn('Добавить ещё счёт', 'acc:start'),
};

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const monthName = (p: string | null) => (p && /^\d{4}-\d{2}$/.test(p) ? `${MONTHS[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}` : 'последний месяц');
const rub = (s: string | number) => `${Number(s).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;

export const AT = {
  intro: reply(
    'Чтобы показать долг и квитанцию, нужно убедиться, что счёт ваш. Понадобятся: ваш номер телефона (кнопкой), номер лицевого счёта и сумма из последней квитанции. Мы сверим их с данными организации.',
    [ACC.start], [B.menu],
  ),
  askContact: reply('Нажмите «Поделиться номером» — номер, набранный вручную, для проверки не подходит.', [B.contact], [B.menu]),
  askNumber: reply('Напишите номер лицевого счёта — он есть в квитанции.', [B.menu]),
  badNumber: reply('Номер лицевого счёта — это только цифры, как в квитанции. Напишите его ещё раз.', [B.menu]),
  badAmount: reply('Напишите сумму цифрами, например 1520,40.', [B.menu]),
  locked: reply('Слишком много неудачных попыток. Попробуйте завтра или обратитесь в офис организации.', [B.menu]),
  confirmed: 'Готово, счёт привязан.',
  pending: reply('Данные квитанции совпали, но номер телефона не совпал с записанным в организации. Передали сотруднику на проверку — загляните сюда позже, кнопка «Мой лицевой счёт».', [B.menu]),
  waiting: reply('Ваш счёт проверяет сотрудник организации. Загляните позже.', [ACC.unlink], [B.menu]),
  unlinked: reply('Счёт отвязан. Привязать снова можно в любой момент.', [B.menu]),
  rejected: 'Сотрудник не смог подтвердить, что счёт ваш. Обратитесь в абонентский отдел организации с паспортом.',
  revoked: 'Привязка снята: в организации изменились данные плательщика или телефон. Пройдите проверку ещё раз.',
};

export function askAmount(field: 'toPay' | 'charged', period: string | null): Reply {
  const what = field === 'charged' ? '«Начислено»' : '«Итого к оплате»';
  return reply(`Напишите сумму ${what} из квитанции за ${monthName(period)}.`, [B.menu]);
}

function summaryText(s: AccountSummary): string {
  const lines = [`Лицевой счёт ${s.number}: ${s.address}${s.premise ? `, ${flatText(s.premise)}` : ''}`];
  if (s.receipt) lines.push(`Квитанция за ${monthName(s.receipt.period)}: к оплате ${rub(s.receipt.toPay)}.`);
  if (s.debt && Number(s.debt.amount) > 0 && s.debt.months >= 1) lines.push(`Задолженность: ${rub(s.debt.amount)}, не оплачено месяцев: ${s.debt.months}.`);
  if (s.debt?.powerOff) lines.push('Электроэнергия отключена за долг.');
  for (const m of s.meters) lines.push(m.overdue ? `Счётчик «${m.service}»: срок поверки прошёл ${m.due}.` : `Счётчик «${m.service}»: поверка до ${m.due}.`);
  return lines.join('\n');
}

async function show(ports: Ports, state: DialogState, readings: boolean, before: string[] = []): Promise<Outcome> {
  const s = await ports.accountSummary();
  const head = [...before, ...(s.revoked > 0 ? [AT.revoked] : []), ...(s.rejected && s.confirmed.length === 0 ? [AT.rejected] : [])];
  if (s.confirmed.length === 0 && s.pending > 0) return { state, replies: [{ ...AT.waiting, text: [...head, AT.waiting.text].join('\n\n') }] };
  if (s.confirmed.length === 0) return { state, replies: [{ ...AT.intro, text: [...head, AT.intro.text].join('\n\n') }] };
  const text = [...head, ...s.confirmed.map(summaryText), 'Данные — на дату последней выгрузки из учётной системы организации.'].join('\n\n');
  const rows = readings ? [[RD.open], [ACC.another], [ACC.unlink], [B.menu]] : [[ACC.another], [ACC.unlink], [B.menu]];
  return { state: { ...state, step: 'idle', acc: undefined }, replies: [reply(text, ...rows)] };
}

function start(state: DialogState, resident: Resident): Outcome {
  if (!resident.phoneVerified) return { state: { ...state, step: 'acc_phone' }, replies: [AT.askContact] };
  return { state: { ...state, step: 'acc_number', acc: undefined }, replies: [AT.askNumber] };
}

/** Кнопки «acc…». Галочка выключена — как будто кнопки нет. */
export async function onAccountButton(ports: Ports, state: DialogState, resident: Resident, action: string): Promise<Outcome> {
  if (!resident.accounts) return { state, replies: [menu(Boolean(state.draft))] };
  if (action === 'acc') return show(ports, state, Boolean(resident.readings));
  if (action === 'acc:rd' || action.startsWith('acc:rd:')) return onReadingButton(ports, state, resident, action);
  if (action === 'acc:start') return start(state, resident);
  if (action === 'acc:unlink') {
    await ports.accountUnlink();
    return { state: { ...state, step: 'idle', acc: undefined }, replies: [AT.unlinked] };
  }
  return { state, replies: [menu(Boolean(state.draft), true)] };
}

/** Контакт на шаге проверки: подтверждённый мессенджером номер — дальше, иначе просим кнопку снова. */
export function onAccountContact(state: DialogState, verified: boolean): Outcome {
  if (!verified) return { state, replies: [AT.askContact], resident: {} };
  return { state: { ...state, step: 'acc_number', acc: undefined }, replies: [AT.askNumber] };
}

/** Текст на шагах проверки: номер счёта, затем сумма. */
export async function onAccountText(ports: Ports, state: DialogState, text: string, readings = false): Promise<Outcome> {
  if (state.step === 'acc_reading') return readings ? onReadingText(ports, state, text) : { state: { ...state, step: 'idle', rd: undefined }, replies: [menu(Boolean(state.draft), true)] };
  if (state.step === 'acc_phone') return { state, replies: [AT.askContact] };
  if (state.step === 'acc_number') {
    const number = parseAccountNumber(text);
    if (!number) return { state, replies: [AT.badNumber] };
    const s = await ports.accountStart(number);
    if (s.locked) return { state: { ...state, step: 'idle', acc: undefined }, replies: [AT.locked] };
    return { state: { ...state, step: 'acc_amount', acc: { number, field: s.field } }, replies: [askAmount(s.field, s.period)] };
  }
  const amount = parseAmount(text);
  if (amount === null || !state.acc) return { state, replies: [AT.badAmount] };
  const r = await ports.accountVerify(state.acc.number, amount, state.acc.field);
  const idle = { ...state, step: 'idle' as const, acc: undefined };
  if (r.kind === 'confirmed') return show(ports, idle, readings, [AT.confirmed]);
  if (r.kind === 'pending') return { state: idle, replies: [AT.pending] };
  if (r.kind === 'locked') return { state: idle, replies: [AT.locked] };
  return {
    state: { ...state, step: 'acc_number', acc: undefined },
    replies: [reply(`Номер счёта или сумма не совпали с данными организации. Осталось попыток: ${r.left}. Напишите номер лицевого счёта ещё раз.`, [B.menu])],
  };
}
