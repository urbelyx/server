// Порты движка на выдуманных данных: три дома, справка из нескольких тем. Без базы.
import type { Intake } from '../../settings/index.ts';
import { matchCodes } from '../../reference/index.ts';
import { normalize } from '../service/text.ts';
import type { AccountPorts } from '../service/account-check.ts';
import type { Answer, Clarification, Draft, FoundHouse, HouseService, MyRequest, OutageInfo, Ports, RequestAddition, Story, TalkPorts } from '../service/types.ts';

export const HOUSES: FoundHouse[] = [
  { houseId: 'h1', text: 'ул. Выдуманная, 15', tokens: ['выдуманная', '15'] },
  { houseId: 'h2', text: 'пр. Примерный, 11', tokens: ['примерный', '11'] },
  { houseId: 'h3', text: 'пр. Примерный, 8/1', tokens: ['примерный', '8/1'] },
  { houseId: 'h4', text: 'ул. Учебная, 3', tokens: ['учебная', '3'] },
  { houseId: 'h5', text: 'пер. Учебный, 3', tokens: ['учебный', '3'] },
];

export interface Fake extends Ports {
  submitted: { draft: Draft; seq: number }[];
  clarified: ({ number: number } & Clarification)[];
  agreed: Map<string, Answer>;
  requests: MyRequest[];
  added: ({ number: number } & RequestAddition)[];
  rated: { number: number; score: number; comment?: string }[];
  feedbacks: { number: number; text: string; photos: string[]; waiting: boolean }[];
  services: Map<string, HouseService>;
  hours: Intake;
  /** Действующее отключение любого ресурса по любому дому. */
  off: OutageInfo | null;
  reported: Draft[];
  passed: Story[];
}

function fakeFeedback(requests: MyRequest[]): Pick<Fake, 'feedbacks' | 'lastDone' | 'feedback'> {
  const feedbacks: Fake['feedbacks'] = [];
  return {
    feedbacks,
    async lastDone() {
      return requests.find((r) => r.status === 'closed')?.number ?? null;
    },
    async feedback(number, said, waiting) {
      feedbacks.push({ number, ...said, waiting });
    },
  };
}

type FakeTalk = TalkPorts & Pick<Fake, 'added' | 'rated' | 'feedbacks' | 'services'>;
function fakeTalk(requests: MyRequest[]): FakeTalk {
  const added: Fake['added'] = [];
  const rated: Fake['rated'] = [];
  const services = new Map<string, HouseService>([['h1', { title: 'ЖЭУ 1', phone: '0-00-01' }], ['h2', { title: 'ЖЭУ 2', phone: null }]]);
  const find = (n: number) => requests.find((r) => r.number === n);
  /** «Опять пахнет» значит опасность рядом с заявкой о газе. */
  const again = (r: MyRequest | undefined, text: string) => r?.title === 'Запах газа' && /пахнет|запах/u.test(text);
  return {
    added,
    rated,
    services,
    ...fakeFeedback(requests),
    async addToRequest(number, a) {
      const r = find(number);
      if (!r) return 'none';
      if (r.status === 'closed' || r.status === 'cancelled') return again(r, a.text) ? 'danger' : 'closed';
      if (a.kind === 'call_request' && added.some((x) => x.number === number && x.kind === 'call_request')) return 'already';
      added.push({ number, ...a });
      return 'added';
    },
    async dangerNear(text) {
      const r = requests.find((x) => again(x, text));
      return r ? { number: r.number, kind: 'gas' } : null;
    },
    async requestPlace(number) {
      const r = find(number);
      const h = HOUSES.find((x) => x.text === r?.addressText);
      return h ? { house: { houseId: h.houseId, text: h.text }, flat: '7', phone: null } : null;
    },
    async rate(number, score) {
      const r = find(number);
      if (!r) return 'none';
      if (r.status !== 'closed') return 'not_closed';
      if (rated.some((x) => x.number === number)) return 'already';
      rated.push({ number, score });
      return 'saved';
    },
    async rateComment(number, text) {
      rated.find((x) => x.number === number)!.comment = text;
      return false;
    },
    async houseService(houseId) {
      return services.get(houseId) ?? null;
    },
  };
}

/** Что ушло диспетчеру в «Прочитайте сами». */
function fakePass(): Pick<Fake, 'passed' | 'pass'> {
  const passed: Story[] = [];
  return {
    passed,
    async pass(story) {
      passed.push(story);
    },
  };
}

export function fakePorts(agreedCodes: string[] = ['emergency_phones', 'intercom', 'heating_season', 'thanks']): Fake {
  const agreed = new Map<string, Answer>(agreedCodes.map((c) => [c, { text: `Ответ темы ${c}`, buttons: ['main_menu'] }]));
  const submitted: { draft: Draft; seq: number }[] = [];
  const clarified: Fake['clarified'] = [];
  const requests: MyRequest[] = [];
  return {
    ...fakePass(),
    submitted, clarified, agreed,
    requests,
    hours: { open: true, next: null },
    async intake() {
      return this.hours;
    },
    ...fakeOutage(),
    ...fakeTalk(requests),
    ...fakeAccounts(),
    ...fakeReadings(),
    async housesIn(text) {
      const words = new Set(normalize(text).split(' '));
      return HOUSES.filter((h) => h.tokens.every((t) => words.has(t)));
    },
    async reference(n) {
      const code = matchCodes(n).find((c) => agreed.has(c));
      return code ? { code, answer: agreed.get(code)! } : null;
    },
    async topic(code) {
      return agreed.get(code) ?? null;
    },
    async topics() {
      return [...agreed.keys()].map((code) => ({ code, title: `Тема ${code}` }));
    },
    async submit(draft, seq) {
      submitted.push({ draft, seq });
      requests.unshift({ number: submitted.length, title: 'Заявка', status: 'new', addressText: draft.house?.text ?? '' });
      return { number: submitted.length };
    },
    async clarify(number, c) {
      const r = requests.find((x) => x.number === number);
      if (!r) return 'none';
      if (r.status === 'closed' || r.status === 'cancelled') return 'closed';
      clarified.push({ number, ...c });
      if (c.house) r.addressText = c.house.text;
      return 'added';
    },
    async myRequests() {
      return requests;
    },
  };
}

/** Прибор один, прежнее показание 100. */
function fakeReadings(): Pick<Fake, 'readingMeters' | 'readingSubmit'> {
  return {
    async readingMeters() {
      return [{ id: 'm1', label: 'Х/вода, кв. 7' }];
    },
    async readingSubmit(meterId, text) {
      const v = text.trim().replace(',', '.');
      if (!/^\d+(\.\d+)?$/.test(v)) return { kind: 'bad_value' as const };
      if (Number(v) < 100) return { kind: 'done' as const, status: 'rejected' as const, problem: 'less_than_previous' as const, value: v, service: 'Х/вода', previous: { value: '100', readOn: '2026-11-20' }, digits: 5 };
      return { kind: 'done' as const, status: 'accepted' as const, problem: null, value: v, service: 'Х/вода', previous: { value: '100', readOn: '2026-11-20' }, digits: 5 };
    },
  };
}

/** Выдуманный счёт 900001 с квитанцией 700,50 ₽ за ноябрь. */
function fakeAccounts(): AccountPorts {
  let linked = false;
  return {
    async accountStart() {
      return { locked: false, field: 'toPay' as const, period: '2026-11' };
    },
    async accountVerify(number, amount) {
      if (number === '900001' && amount === 700.5) {
        linked = true;
        return { kind: 'confirmed' as const };
      }
      return { kind: 'wrong' as const, left: 2 };
    },
    async accountSummary() {
      const confirmed = linked
        ? [{ number: '900001', address: 'ул. Выдуманная, 15', premise: '7', receipt: { period: '2026-11', toPay: '700.50' }, debt: null,
            meters: [{ service: 'Холодная вода', due: '01.01.2027', overdue: false }] }]
        : [];
      return { confirmed, pending: 0, revoked: 0, rejected: false };
    },
    async accountUnlink() {
      const n = linked ? 1 : 0;
      linked = false;
      return n;
    },
  };
}

/** Отключений нет, пока тест не поставит `off`. */
function fakeOutage(): Pick<Fake, 'off' | 'reported' | 'outage' | 'report'> {
  return {
    off: null,
    reported: [],
    async outage() {
      return this.off;
    },
    async report(draft) {
      if (!this.off) return null;
      this.reported.push(draft);
      return { number: 100 + this.reported.length };
    },
  };
}
