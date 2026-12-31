// Состояние диалога и порты движка. Движок не знает о базе: всё внешнее — через порты.
import type { AccountPorts, AmountField } from './account-check.ts';
import type { HazardKind } from '../../hazard/index.ts';
import type { SubmitResult } from '../../readings/index.ts';
import type { Intake } from '../../settings/index.ts';
import type { ProblemKind } from './problem.ts';

export interface Button {
  text: string;
  kind: 'action' | 'contact';
  action: string | null;
}
export interface Reply {
  text: string;
  buttons: Button[][];
}

/** Организация, которая обслуживает чужой дом: что сказать жителю. */
export interface PartnerContacts {
  title: string;
  phone: string | null;
  hours: string | null;
}

export interface HouseRef {
  houseId: string;
  text: string;
  /** Дом другой организации, и её телефон проверен: житель получает контакты вместо заявки. */
  partner?: PartnerContacts;
}

export type HazardAnswer = 'yes' | 'no' | 'unknown';

export type OutageAnswer = 'house' | 'own' | 'part' | 'check';

/** Подтверждённое отключение по адресу жителя. */
export interface OutageInfo {
  id: string;
  resource: 'cold_water' | 'hot_water' | 'heating' | 'electricity' | 'gas';
  planned: boolean;
  reason: string;
  /** Срок восстановления; null — неизвестен. */
  until: Date | null;
  overdue: boolean;
  /** Отключена только часть дома: попадает ли туда житель, неизвестно. */
  part: boolean;
}

/** Черновик заявки: бот спрашивает только то, чего не хватает. */
export interface Draft {
  problem: string | null;
  kind: ProblemKind | null;
  house: HouseRef | null;
  options: HouseRef[];
  flat: string | null;
  common: boolean;
  phone: string | null;
  noPhone: boolean;
  hazard: HazardAnswer | null;
  /** Вид неисправности определил помощник (ИИ), а не правила. */
  kindByAi?: boolean;
  /** Опасность увидел помощник (ИИ), а не правила: тревога та же, диспетчеру видно, чья это догадка. */
  aiHazard?: boolean;
  /** По адресу действует отключение: какое и что ответил житель. check — срок прошёл, решает диспетчер. */
  outage?: { id: string; answer: OutageAnswer | null };
  /** Номера присланных фото. */
  photos?: string[];
  /** Опасность: заявка уже у диспетчера под этим номером, бот только уточняет место и телефон (service/alarm.ts). */
  number?: number;
  /** Когда её завели. */
  raisedAt?: string;
  /** Житель замолчал, и в заявке это отмечено. */
  silent?: boolean;
  /** О брошенной заявке житель уже получил напоминание: оно одно. */
  reminded?: boolean;
  /** Номер квартиры не назвал, а сказанное вместо него ушло диспетчеру: дальше спрашиваем телефон. */
  noFlat?: boolean;
}

/** Что житель уточнил по заявке об опасности, которая уже у диспетчера. Указано только новое. */
export interface Clarification {
  house?: HouseRef;
  flat?: string;
  common?: boolean;
  phone?: string;
  /** Под его слова подходит несколько домов: диспетчеру видны все. */
  options?: string[];
  /** Слова, которые ответом на вопрос бота не стали. */
  said?: string;
  photos?: string[];
  /** Молчал и снова пишет. */
  back?: boolean;
}

export type Step =
  | 'idle' | 'problem' | 'address' | 'house_choice' | 'flat' | 'phone' | 'hazard' | 'confirm'
  | 'outage_scale'
  | 'acc_phone' | 'acc_number' | 'acc_amount' | 'acc_reading'
  | 'note' | 'rate_comment' | 'jeu';

export interface DialogState {
  step: Step;
  draft: Draft | null;
  /** Сколько заявок подано из этого диалога — для ключа источника. */
  seq: number;
  /** Когда последний раз предупреждали об опасности каждого вида: не чаще раза в 10 минут. */
  warned?: Record<string, string>;
  /** Когда житель последний раз назвал опасность, словами или кнопкой: полчаса после этого он в очередях первый. */
  danger?: string;
  /** Когда житель написал слова, которые дошли с задержкой: об этом скажет заявка. */
  late?: string;
  /** Проверка лицевого счёта: названный номер и какую сумму спросили. */
  acc?: { number: string; field: AmountField };
  /** Передача показания: какой прибор выбран. */
  rd?: { meterId: string; label: string };
  /** Запрос к помощнику по накопленному тексту: номер и сколько сообщений в нём было. */
  ai?: { id: string; batch: number } | null;
  /** Дополнение заявки, слова к оценке или поиск ЖЭУ: номер заявки, куда вернуться и до какого времени ждём.
   * closed — «Дополнить» нажали у завершённой: к ней относятся только слова об опасности. */
  talk?: { number: number; back: Step; until: string; closed?: boolean };
  /** Сотрудник написал жителю по заявке (или житель её дополнял): до этого времени его слова идут в заявку.
   * outage — обращение закрыто отключением: посторонний вопрос к нему не относится. */
  ask?: { number: number; until: string; outage?: boolean };
  /** Сколько раз подряд бот не понял жителя и что тот писал. */
  misses?: { n: number; said: string[] };
  /** Диспетчер прочитал сообщение и попросил уточнить: о чём была речь и до какого времени ждём ответа. */
  clarify?: { story: string; until: string };
  /** Фото, про которое спросили «к какой заявке»: ждёт один ответ. */
  held?: { text: string; photos: string[] };
}

/** Что понял помощник (ИИ) — уже проверено ядром по спискам и порогам (assist.ts). Только подсказка правилам. */
export interface Hint {
  intent: 'problem' | 'question' | 'application_status' | 'human' | 'thanks' | 'no_problem' | 'other';
  problem: ProblemKind | null;
  hazard: boolean;
  reference: string | null;
  confidence: number;
}

export interface Resident {
  phone: string | null;
  lastAddress: HouseRef | null;
  /** Номер пришёл кнопкой мессенджера (подтверждён им), а не набран руками. */
  phoneVerified?: boolean;
  /** Галочка организации «счёт жителя в боте». Выключена — раздела счёта в боте нет. */
  accounts?: boolean;
  /** Галочки «счёт жителя в боте» и «файл показаний» обе включены: бот принимает показания. */
  readings?: boolean;
}

export interface Answer {
  text: string;
  /** Кнопки темы справки: new_request, my_requests, main_menu. */
  buttons: string[];
}

export interface MyRequest {
  number: number;
  title: string;
  status: string;
  addressText: string;
  /** Закрыта без выезда мастера. */
  withoutVisit?: boolean;
  /** Связана с известным отключением. */
  outage?: boolean;
  /** Дом обслуживает другая организация: дали её контакты или передали ей. */
  partnerTitle?: string | null;
  /** Отложена: чего ждём, словами для жителя. */
  waiting?: string | null;
}

export interface FoundHouse {
  houseId: string;
  text: string;
  tokens: string[];
  partner?: PartnerContacts;
}

export interface HouseService {
  title: string;
  phone: string | null;
}
export interface RequestAddition {
  kind: 'message' | 'call_request';
  text: string;
  photos: string[];
}
/**
 * already — просьба связаться уже есть и без ответа; closed — заявка завершена; danger — завершена, а в словах опасность; none — не его заявка. Обращение было закрыто
 * отключением: noted — записано, отключение то же; returned — снова в работе; asked — диспетчер прочитает и решит.
 */
export type AddResult = 'added' | 'already' | 'closed' | 'danger' | 'none' | 'noted' | 'returned' | 'asked';
export type RateResult = 'saved' | 'already' | 'not_closed' | 'none';

/** Куда и по какому телефону была прежняя заявка — чтобы об опасности не переспрашивать. */
export interface RequestPlace {
  house: HouseRef;
  flat: string | null;
  phone: string | null;
}

export interface TalkPorts {
  addToRequest(number: number, addition: RequestAddition): Promise<AddResult>;
  /** null — заявка не его или дом в ней не определён. */
  requestPlace(number: number): Promise<RequestPlace | null>;
  rate(number: number, score: number): Promise<RateResult>;
  /** Последняя заявка, о выполнении которой жителю сказали за последние трое суток: её он сейчас и оценивает. */
  lastDone(): Promise<number | null>;
  /** Слова о работе по выполненной заявке, без оценки. waiting — диспетчеру есть что сделать. */
  feedback(number: number, said: { text: string; photos: string[] }, waiting: boolean): Promise<void>;
  /** true — по словам к этой заявке видно опасность («опять пахнет» к закрытой о газе). */
  rateComment(number: number, text: string): Promise<boolean>;
  /** Последняя заявка жителя, рядом с которой эти слова значат опасность («опять пахнет», а в ней был газ). null — такой нет или она давняя. */
  dangerNear(text: string): Promise<{ number: number; kind: HazardKind } | null>;
  /** Кто обслуживает дом. null — дом ни за кем не закреплён. */
  houseService(houseId: string): Promise<HouseService | null>;
}

/** Что житель успел рассказать боту. */
export interface Story {
  text: string;
  photos: string[];
  phone: string | null;
}

export interface Ports extends AccountPorts, TalkPorts {
  /** Отдать рассказ диспетчеру в «Прочитайте сами», без заявки. */
  pass(story: Story): Promise<void>;
  /** Открыт ли приём заявок по часам организации. */
  intake(): Promise<Intake>;
  housesIn(text: string): Promise<FoundHouse[]>;
  /** Согласованная тема справки по словам вопроса. */
  reference(normalized: string): Promise<{ code: string; answer: Answer } | null>;
  topic(code: string): Promise<Answer | null>;
  topics(): Promise<{ code: string; title: string }[]>;
  /** contacts — обращение записано, но ремонт ведёт другая организация: жителю дали её контакты. Дом бывает неизвестен только у опасности. */
  submit(draft: Draft, seq: number): Promise<{ number: number; contacts?: PartnerContacts | null }>;
  /** Дополнить заявку об опасности, пока житель отвечает боту. closed и danger — её уже закрыли. */
  clarify(number: number, c: Clarification): Promise<AddResult>;
  /** Действующее отключение того, на что жалуется житель, по его дому. */
  outage(kind: ProblemKind, houseId: string): Promise<OutageInfo | null>;
  /** Сохранить обращение и связать с отключением, без заявки на ремонт. null — отключение завершили или в словах не всё понятно. */
  report(draft: Draft, seq: number): Promise<{ number: number } | null>;
  myRequests(): Promise<MyRequest[]>;
  /** Действующие приборы на подтверждённых счетах жителя. */
  readingMeters(): Promise<{ id: string; label: string }[]>;
  readingSubmit(meterId: string, text: string): Promise<SubmitResult>;
}

export type Input =
  | { kind: 'text'; text: string; photos?: string[]; hint?: Hint | null }
  | { kind: 'button'; action: string }
  | { kind: 'contact'; phone: string; verified?: boolean }
  | { kind: 'attachment'; image: boolean }
  | { kind: 'started' };

export interface Outcome {
  state: DialogState;
  replies: Reply[];
  resident?: Partial<Resident>;
  /** Бот не понял жителя: ответ по кругу, а не шаг вперёд. */
  miss?: true;
}

export const emptyState = (): DialogState => ({ step: 'idle', draft: null, seq: 0 });
export const emptyDraft = (): Draft => ({
  problem: null, kind: null, house: null, options: [], flat: null, common: false, phone: null, noPhone: false, hazard: null,
});
