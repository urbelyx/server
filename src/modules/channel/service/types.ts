// Состояние диалога и порты движка. Движок не знает о базе: всё внешнее — через порты.
import type { AccountPorts, AmountField } from './account-check.ts';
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

export interface HouseRef {
  houseId: string;
  text: string;
}

export type HazardAnswer = 'yes' | 'no' | 'unknown';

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
}

export type Step =
  | 'idle' | 'problem' | 'address' | 'house_choice' | 'flat' | 'phone' | 'hazard' | 'confirm'
  | 'acc_phone' | 'acc_number' | 'acc_amount';

export interface DialogState {
  step: Step;
  draft: Draft | null;
  /** Сколько заявок подано из этого диалога — для ключа источника. */
  seq: number;
  /** Когда последний раз предупреждали об опасности каждого вида: не чаще раза в 10 минут. */
  warned?: Record<string, string>;
  /** Проверка лицевого счёта: названный номер и какую сумму спросили. */
  acc?: { number: string; field: AmountField };
}

export interface Resident {
  phone: string | null;
  lastAddress: HouseRef | null;
  /** Номер пришёл кнопкой мессенджера (подтверждён им), а не набран руками. */
  phoneVerified?: boolean;
  /** Галочка организации «счёт жителя в боте». Выключена — раздела счёта в боте нет. */
  accounts?: boolean;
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
}

export interface FoundHouse {
  houseId: string;
  text: string;
  tokens: string[];
}

export interface Ports extends AccountPorts {
  housesIn(text: string): Promise<FoundHouse[]>;
  /** Согласованная тема справки по словам вопроса. */
  reference(normalized: string): Promise<{ code: string; answer: Answer } | null>;
  topic(code: string): Promise<Answer | null>;
  topics(): Promise<{ code: string; title: string }[]>;
  submit(draft: Draft, seq: number): Promise<{ number: number }>;
  myRequests(): Promise<MyRequest[]>;
}

export type Input =
  | { kind: 'text'; text: string }
  | { kind: 'button'; action: string }
  | { kind: 'contact'; phone: string; verified?: boolean }
  | { kind: 'attachment' }
  | { kind: 'started' };

export interface Outcome {
  state: DialogState;
  replies: Reply[];
  resident?: Partial<Resident>;
}

export const emptyState = (): DialogState => ({ step: 'idle', draft: null, seq: 0 });
export const emptyDraft = (): Draft => ({
  problem: null, kind: null, house: null, options: [], flat: null, common: false, phone: null, noPhone: false, hazard: null,
});
