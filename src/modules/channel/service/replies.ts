// Тексты и кнопки бота. Без телефонов и адресов организации: их бот берёт только из справки организации.
import { flatText } from '../../hazard/index.ts';
import type { Button, Draft, HazardAnswer, MyRequest, PartnerContacts, Reply } from './types.ts';

export const btn = (text: string, action: string): Button => ({ text, kind: 'action', action });
export const reply = (text: string, ...rows: Button[][]): Reply => ({ text, buttons: rows });

export const B = {
  newRequest: btn('Оставить заявку', 'new'),
  my: btn('Мои заявки', 'my'),
  reference: btn('Справка', 'ref'),
  menu: btn('Главное меню', 'menu'),
  resume: btn('Продолжить заявку', 'resume'),
  send: btn('Отправить', 'send'),
  editAddress: btn('Изменить адрес', 'edit_address'),
  service: btn('Моё ЖЭУ', 'jeu'),
  drop: btn('Отменить', 'drop'),
  common: btn('Подъезд, подвал, двор', 'common'),
  noPhone: btn('Без телефона', 'nophone'),
  pass: btn('Передать диспетчеру', 'pass'),
  contact: { text: 'Поделиться номером', kind: 'contact', action: null } as Button,
};

const TOPIC_BUTTONS: Record<string, Button> = { new_request: B.newRequest, my_requests: B.my, main_menu: B.menu };
export const topicButtons = (codes: string[]): Button[][] =>
  [...codes.filter((c) => c in TOPIC_BUTTONS), ...(codes.includes('main_menu') ? [] : ['main_menu'])].map((c) => [TOPIC_BUTTONS[c]!]);

export function menu(hasDraft: boolean, accounts = false): Reply {
  const rows = [[B.newRequest], [B.my], [B.service], [B.reference]];
  if (accounts) rows.push([btn('Мой лицевой счёт', 'acc')]);
  if (hasDraft) rows.unshift([B.resume]);
  return reply('Здесь можно оставить заявку о неисправности в доме или квартире, узнать, что с вашей заявкой, и найти ответы на частые вопросы. Опишите, что случилось, одним сообщением или выберите:', ...rows);
}

export const T = {
  greeting: 'Здравствуйте!',
  thanks: reply('Пожалуйста! Если что-то ещё понадобится, пишите сюда.', [B.menu]),
  notUnderstood: reply('Не понял вас. Если что-то сломалось, опишите одним сообщением: что случилось и где (улица, дом, квартира). Или выберите:', [B.newRequest], [B.my], [B.reference]),
  noAnswer: reply('Готового ответа на этот вопрос у меня нет. Если это неисправность — опишите её, и я оформлю заявку.', [B.newRequest], [B.reference], [B.menu]),
  askProblem: reply('Опишите, что случилось: например, «течёт батарея в комнате» или «не горит свет в подъезде».'),
  askDangerPlace: 'Где это происходит? Напишите улицу и номер дома, например «Ленина 15 кв 7».',
  houseNotFound: reply('Не нашёл такой дом среди домов, которые мы обслуживаем. Напишите улицу и номер дома ещё раз, например «Ленина 15 кв 7».', [B.drop]),
  pickHouse: 'Какой из этих домов?',
  askFlat: reply('Номер квартиры? Если неисправность в подъезде, подвале или во дворе — нажмите кнопку.', [B.common]),
  askPhone: reply('Оставьте телефон для связи: нажмите «Поделиться номером» или напишите номер.', [B.contact], [B.noPhone]),
  phoneSaved: reply('Телефон записал.'),
  useButtons: reply('Не понял ответ. Выберите кнопку под вопросом.'),
  askHazard: reply('Есть ли опасность: вода рядом с электричеством, сильный поток воды, угроза людям или имуществу?', [btn('Да', 'hz:yes'), btn('Нет', 'hz:no')], [btn('Не знаю', 'hz:unknown')]),
  /** Перед первым вопросом заявки, если в том же сообщении был и справочный вопрос. */
  faultToo: 'А о неисправности оформлю отдельную заявку.',
  /** Нет воды, света или тепла, житель спрашивает «когда дадут», а согласованного ответа нет. Сроки не придумываем. */
  /** То же, но адрес ещё не назван: отключение проверим по нему. */
  termByAddress: 'Проверю, есть ли по вашему адресу сведения об отключении. Если их нет, оформлю заявку.',
  noTerm: 'Когда включат, сказать не могу: сведений о сроках у меня нет. Оформлю заявку.',
  dropped: reply('Черновик заявки удалён.', [B.menu]),
  nothingToCancel: reply('Черновика заявки нет. Поданную заявку может отменить только диспетчер — позвоните в диспетчерскую.', [B.menu]),
  noRequests: reply('У вас пока нет заявок, поданных здесь.', [B.newRequest], [B.menu]),
  urgent: 'Если есть угроза жизни — звоните 112. Опишите, что случилось и где, — я сразу оформлю заявку.',
  givenToPeople: reply('Программа не смогла разобрать ваше сообщение, его прочитает диспетчер. Если срочно, звоните в диспетчерскую, при угрозе жизни — 112.', [B.menu]),
  passed: reply('Передал диспетчеру ваши слова, он прочитает их сам. Ответ придёт сюда. При угрозе жизни звоните 112.', [B.newRequest], [B.menu]),
  noTopics: reply('Справка пока не заполнена.', [B.menu]),
};

export function otherCityReply(city: string): Reply {
  return reply(`Похоже, адрес не в нашем городе (${city}). Мы принимаем заявки только по домам, которые обслуживаем. Напишите улицу и номер дома.`, [B.drop]);
}

const short = (text: string) => (text.length > 120 ? `${text.slice(0, 119)}…` : text);

/** Заявку начали и не отправили. */
export function reminder(d: Draft): Reply {
  const about = [d.problem && `«${short(d.problem)}»`, d.house && addressLine(d)].filter(Boolean).join(', ');
  return reply(`Вы начали заявку, но не отправили её${about ? `: ${about}` : ''}. Диспетчер её пока не видит. Продолжим?`, [B.resume], [B.drop]);
}

const HAZARD_TEXT: Record<HazardAnswer, string> = { yes: 'есть', no: 'нет', unknown: 'житель не знает' };

export function addressLine(d: Draft): string {
  if (!d.house) return 'не указан';
  return `${d.house.text}${d.flat ? `, ${flatText(d.flat)}` : d.common ? ' (подъезд, подвал или двор)' : ''}`;
}

export function confirmCard(d: Draft): Reply {
  const lines = [
    'Проверьте заявку:',
    `• Что случилось: ${d.problem ?? '—'}`,
    `• Адрес: ${addressLine(d)}`,
    `• Телефон: ${d.phone ?? 'не указан'}`,
  ];
  if (d.photos?.length) lines.push(`• Фото: ${d.photos.length}`);
  if (d.hazard) lines.push(`• Опасность: ${HAZARD_TEXT[d.hazard]}`);
  return reply(lines.join('\n'), [B.send], [B.editAddress, B.drop]);
}

export const submitted = (n: number): Reply =>
  reply(`Заявка №${n} зарегистрирована. О ходе работ я напишу сюда. Узнать, что с заявкой, можно кнопкой «Мои заявки».`, [B.my], [B.menu]);

/** «УК «Пример». Телефон: 0-00-00. Когда отвечают: пн–пт 8:00–17:00.» */
function contactLines(p: PartnerContacts): string {
  return [p.title, p.phone ? `Телефон: ${p.phone}` : null, p.hours ? `Когда отвечают: ${p.hours}` : null].filter(Boolean).join('\n');
}

export const contactsReply = (n: number, p: PartnerContacts): Reply =>
  reply(`Этот дом обслуживает другая организация. Чтобы оформить ремонт, обратитесь к ней:\n${contactLines(p)}\n\nВаше обращение я записал под №${n}, но мастера по нему мы не отправляем.`, [B.menu]);

export const STATUS_WORD: Record<string, string> = {
  new: 'зарегистрирована', assigned: 'передана исполнителю', in_progress: 'в работе', done: 'выполнена, ждёт проверки',
  closed: 'выполнена', cancelled: 'отменена',
};

const stateWords = (r: MyRequest): string => {
  if (r.partnerTitle) return `ремонт ведёт ${r.partnerTitle}`;
  if (r.outage) return 'связана с отключением';
  if (r.waiting) return r.waiting;
  return r.withoutVisit ? 'закрыта без выезда' : (STATUS_WORD[r.status] ?? r.status);
};

export function myRequests(items: MyRequest[]): Reply {
  if (items.length === 0) return T.noRequests;
  const lines = items.map((r) => `№${r.number} — ${r.title} (${r.addressText}): ${stateWords(r)}`);
  const open = items.filter((r) => r.status !== 'closed' && r.status !== 'cancelled').slice(0, 5);
  const add = open.map((r) => [btn(`Дополнить №${r.number}`, `add:${r.number}`)]);
  return reply(['Ваши последние заявки:', ...lines].join('\n'), ...add, [B.newRequest], [B.menu]);
}

/** Сообщение жителю о ходе работ. Только смена статуса, без имени исполнителя и без фото. */
export function statusNotice(number: number, title: string, status: string, resolution: string | null = null, partner: PartnerContacts | null = null): Reply | null {
  if (status === 'closed' && resolution === 'outage') {
    return reply(`Обращение №${number} (${title}) связано с отключением по вашему адресу. Когда ресурс восстановят, а у вас его не будет, напишите сюда. Есть и другая неисправность — допишите к обращению.`,
      [btn(`Дополнить №${number}`, `add:${number}`)], [B.my]);
  }
  if (status === 'closed' && partner) {
    const what = resolution === 'passed_to_partner'
      ? 'Мы передали обращение организации, которая ведёт ремонт в вашем доме:'
      : 'Ремонт в вашем доме ведёт другая организация, обратитесь к ней:';
    return reply(`Заявка №${number} (${title}). ${what}\n${contactLines(partner)}\n\nЕсли вопрос остался — напишите сюда.`, [B.my]);
  }
  if (status === 'closed' && resolution) {
    const how = resolution === 'solved_by_phone' ? 'вопрос решён по телефону' : 'вам ответил диспетчер';
    return reply(`Заявка №${number} (${title}) закрыта без выезда мастера: ${how}. Если вопрос остался — напишите сюда.`, [B.my]);
  }
  const text: Record<string, string> = {
    in_progress: `Заявка №${number} (${title}) взята в работу.`,
    closed: `Заявка №${number} (${title}) выполнена. Оцените работу от 1 до 5, где 5 — отлично.`,
    cancelled: `Заявка №${number} (${title}) отменена диспетчером. Если вопрос остался — напишите сюда или позвоните в диспетчерскую.`,
  };
  if (!text[status]) return null;
  const marks = status === 'closed' ? [[1, 2, 3, 4, 5].map((n) => btn(String(n), `rate:${number}:${n}`))] : [];
  return reply(text[status]!, ...marks, [B.my]);
}
