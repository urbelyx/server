// Тексты и кнопки разговора после подачи заявки: дополнение, просьба связаться, оценка, «моё ЖЭУ», фото.
import { B, btn, reply } from './replies.ts';
import type { FoundHouse, HouseRef, HouseService, MyRequest, Reply } from './types.ts';

const CANCEL = btn('Не добавлять', 'talk:cancel');
const isOpen = (r: MyRequest) => r.status !== 'closed' && r.status !== 'cancelled';
export const openRequests = (items: MyRequest[]) => items.filter(isOpen);

export const addButton = (r: MyRequest) => btn(`Дополнить №${r.number}: ${r.title}`.slice(0, 64), `add:${r.number}`);

export const TT = {
  askAddition: (n: number) => reply(`Напишите одним сообщением, что добавить к заявке №${n}. Можно приложить фото.`, [CANCEL]),
  added: (n: number, draft: boolean) =>
    reply(`Добавил к заявке №${n}. Диспетчер увидит это в заявке.`, ...(draft ? [[B.resume]] : [[B.my], [B.newRequest]]), [B.menu]),
  notAdded: (draft: boolean) => reply('Хорошо, к заявке ничего не добавлено.', ...(draft ? [[B.resume]] : []), [B.menu]),
  requestClosed: (n: number) => reply(`Заявка №${n} уже завершена. Если проблема осталась, оставьте новую заявку.`, [B.newRequest], [B.menu]),
  outageNoted: (n: number) => reply(`Записал к обращению №${n}, оно связано с отключением по вашему адресу.`, [B.my], [B.menu]),
  outageReturned: (n: number, danger: boolean) => reply(`Обращение №${n} было закрыто из-за отключения. Вернул его в работу под тем же номером, `
    + `${danger ? 'диспетчер получит его как срочное' : 'диспетчер увидит ваши слова'}.`, [B.my], [B.menu]),
  outageAsked: (n: number) => reply(`Записал к обращению №${n} и снова открыл его: диспетчер прочитает и решит, нужен ли мастер.`, [B.my], [B.menu]),
  dangerAsNew: (old: number, n: number, address: string) =>
    reply(`Заявка №${old} уже завершена, поэтому об опасности я сразу оформил новую — №${n}: ${address}. Диспетчер получит её как срочную.`, [B.my], [B.menu]),
  /** Опасность: заявка уже у диспетчера. Что кто-то едет, не обещаем. told — памятку по этим словам житель уже получил. */
  alarmRaised: (n: number, told: boolean) =>
    `Об опасности уже сообщил в диспетчерскую, заявка №${n}.${told ? '' : ' Если есть угроза жизни, звоните 112.'}`,
  /** Опасность увидел помощник (ИИ), а не правила: он может и ошибиться. */
  alarmByAi: (n: number) =>
    `Похоже, это может быть опасно, поэтому я сразу сообщил в диспетчерскую, заявка №${n}. Если есть угроза жизни, звоните 112.`,
  alarmElsewhere: (n: number, address: string | null, told: boolean) =>
    reply(`Об опасности${address ? ` по адресу ${address}` : ' в другом доме'} сообщил в диспетчерскую отдельно, заявка №${n}.${told ? '' : ' Если есть угроза жизни, звоните 112.'}`),
  /** На вопрос об опасности житель две минуты молчит. Вопрос повторяется под этим же сообщением. */
  noAnswer: (n: number) => `Вы не ответили, есть ли опасность, поэтому я передал ваше сообщение диспетчеру, заявка №${n}. Если есть угроза жизни, звоните 112.`,
  requestStays: (n: number) => reply(
    `Больше ни о чём не спрашиваю. Заявка №${n} уже у диспетчера, он её проверит. Если она не нужна, напишите об этом сюда, я передам.`, [B.my], [B.menu]),
  alarmPassed: 'Передал диспетчеру.',
  alarmNoHouse: 'Передал диспетчеру. Дом по этим словам определить не смог: напишите улицу и номер дома, например «Ленина 15 кв 7».',
  alarmReady: (n: number | null, address: string, phone: string | null) => reply(
    `Записал${n === null ? '' : ` в заявку №${n}`}: ${address}, телефон ${phone ?? 'не указан'}. Если что-то изменится, напишите сюда.`, [B.my], [B.menu]),
  alarmStays: (n: number) => reply(
    `Больше ни о чём не спрашиваю, но заявка №${n} об опасности остаётся у диспетчера: снять её может только он. Если опасности уже нет, напишите об этом сюда, я передам.`, [B.my], [B.menu]),
  requestUnknown: reply('Не нашёл такой заявки среди ваших. Все ваши заявки — по кнопке «Мои заявки».', [B.my], [B.menu]),
  pickRequest: (items: MyRequest[]) => reply('К какой заявке добавить?', ...items.map((r) => [addButton(r)]), [B.menu]),
  photoTo: (items: MyRequest[]) => reply('Фото получил. К какой заявке его приложить?', ...items.map((r) => [addButton(r)]), [B.newRequest], [B.menu]),
  photoTaken: reply('Фото получил, приложу к заявке.'),
  photoFailed: reply('Фото не загрузилось. Пришлите его ещё раз или опишите словами.', [B.menu]),
  onlyPhotos: reply('Я понимаю только текст и фото. Напишите, что случилось, или пришлите фото.', [B.menu]),
  callAsked: (n: number) =>
    reply(`Передал диспетчеру: вы просите связаться по заявке №${n}. Удобное время и подробности можно написать сюда — добавлю в заявку. Если срочно, позвоните.`, [B.menu]),
  callAlready: (n: number) => reply(`Просьбу связаться по заявке №${n} диспетчер уже видит. Если срочно, позвоните.`, [B.menu]),
  rateThanks: reply('Спасибо за оценку!', [B.menu]),
  rateWhy: (n: number) => reply(`Спасибо, оценку записал. Что не так с заявкой №${n}? Напишите одним сообщением — диспетчер увидит.`, [btn('Не писать', 'talk:cancel')]),
  rateSaved: reply('Записал, диспетчер увидит. Если проблема осталась, оставьте новую заявку.', [B.newRequest], [B.menu]),
  rateAlready: reply('Вы уже оценили эту заявку. Спасибо!', [B.menu]),
  rateEarly: reply('Оценить заявку можно после того, как она выполнена.', [B.my], [B.menu]),
  askServiceAddress: reply('Напишите улицу и номер дома — подскажу, кто его обслуживает.', [B.menu]),
  serviceHouseUnknown: reply('Не нашёл такой дом среди домов, которые мы обслуживаем. Напишите улицу и номер дома ещё раз.', [B.menu]),
};

/** Позвать человека: телефон диспетчерской, а если есть заявка в работе — ещё и просьба связаться по ней. */
export function humanReply(phones: string, items: MyRequest[]): Reply {
  const rows = items.slice(0, 3).map((r) => [btn(`Попросить связаться по заявке №${r.number}`, `call:${r.number}`)]);
  return reply(`Чат ведёт бот. Чтобы поговорить с диспетчером, позвоните:\n${phones}`, ...rows, [B.newRequest], [B.menu]);
}

function serviceLine(house: HouseRef | FoundHouse, s: HouseService | null): string {
  if (!s) return `${house.text}\nКто обслуживает этот дом, у меня не записано.`;
  return `${house.text}\nОбслуживает: ${s.title}\n${s.phone ? `Телефон: ${s.phone}` : 'Телефон у меня не записан.'}`;
}

/** Кто обслуживает дом. Если телефона участка нет — телефоны диспетчерской из справки. */
export function serviceReply(items: { house: HouseRef | FoundHouse; service: HouseService | null }[], phones: string | null): Reply {
  const lines = items.map((x) => serviceLine(x.house, x.service));
  if (phones && items.some((x) => !x.service?.phone)) lines.push(phones);
  return reply(lines.join('\n\n'), [btn('Другой адрес', 'jeu:other')], [B.newRequest], [B.menu]);
}
