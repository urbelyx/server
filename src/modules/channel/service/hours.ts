// Часы приёма заявок: что сказать жителю, когда приём закрыт. Опасность принимается всегда.
import type { Intake } from '../../settings/index.ts';
import { detectHazard } from './hazard.ts';
import { normalize } from './text.ts';
import type { Draft, Ports } from './types.ts';

const ON_DAY = ['в понедельник', 'во вторник', 'в среду', 'в четверг', 'в пятницу', 'в субботу', 'в воскресенье'];

function when(i: Intake): string {
  const n = i.next;
  if (!n) return '';
  const day = n.inDays === 0 ? 'сегодня' : n.inDays === 1 ? 'завтра' : n.inDays < 7 ? ON_DAY[n.weekday]! : `${n.date.slice(8)}.${n.date.slice(5, 7)}`;
  return ` Откроется ${day} в ${n.from.replace(/^0/, '')}.`;
}

/** Заявка с опасностью не ждёт утра. */
export const isUrgent = (d: Draft): boolean => d.hazard === 'yes' || d.kind === 'gas' || d.kind === 'explosion';

/** Контактами вместо заявки отвечаем, только когда об опасности речи нет совсем: «не знаю» решает диспетчер. */
export const isCalm = (d: Draft): boolean => !isUrgent(d) && d.hazard !== 'unknown' && !d.aiHazard && !detectHazard(normalize(d.problem ?? ''));

/** Чужой дом: ответить контактами его организации. Обращение на проверку отключения разбирает диспетчер — ему нужны квартира и телефон. */
export const contactsInstead = (d: Draft): boolean => Boolean(d.house?.partner) && isCalm(d) && d.outage?.answer !== 'check';

/** null — приём открыт. Иначе — когда откроется и куда звонить, если срочно. */
export async function closedText(ports: Ports): Promise<string | null> {
  const i = await ports.intake();
  if (i.open) return null;
  const phones = (await ports.topic('emergency_phones'))?.text ?? 'При угрозе жизни звоните 112.';
  return `Сейчас приём заявок закрыт.${when(i)}\n\nЕсли срочно:\n${phones}`;
}
