// Порядок и сроки сигналов сотрудникам: кому, через сколько, когда повторять. Утверждены владельцем 23.12.2026,
// организация меняет их в настройках. Без базы и часов.
import { badRequest } from '../../../http/errors.ts';
import { checkHours, DEFAULT_HOURS, type BotHours } from './bot-hours.ts';

export type SignalKind =
  | 'emergency' | 'overdue' | 'not_taken' | 'unclassified' | 'review' | 'not_accepted' | 'needs_manual'
  | 'report_confirm' | 'report_review' | 'transfer_request' | 'transfer_dispute' | 'outage_check' | 'unparsed';

export type SignalTarget =
  | 'duty_dispatcher' | 'all_dispatchers' | 'service_lead' | 'chief' | 'deputy' | 'master' | 'acceptor' | 'dispatch_lead'
  | 'director' | 'person';

export interface SignalStep {
  /** Минут после прошлой ступени, если сигнал никто не принял. */
  afterMinutes: number;
  to: SignalTarget[];
  /** Присылать и в нерабочее время тем, кто не на смене. */
  anyTime: boolean;
}

export interface SignalRule {
  steps: SignalStep[];
  /** После последней ступени — всем получателям снова с этим промежутком, пока сигнал не примут. */
  repeatMinutes: number;
  /** Через сколько после принятия проверить, сдвинулось ли дело. */
  controlMinutes: number;
}

type RuleName =
  | 'emergency' | 'overdue' | 'notTaken' | 'unclassified' | 'review' | 'reviewEmergency' | 'notAccepted' | 'needsManual'
  | 'reportConfirm' | 'reportReview' | 'transferRequest' | 'transferDispute' | 'outageCheck' | 'unparsed';

export type SignalRules = Record<RuleName, SignalRule> & {
  reviewDigestHours: number;
  reviewEmergencyDigestHours: number;
  /** Когда директору приходит сводка, по часовому поясу workHours. */
  digestAt: string;
  workHours: BotHours;
};

const HOUR = 60;
const DAY = 24 * HOUR;
const at = (afterMinutes: number, to: SignalTarget[], anyTime = false): SignalStep => ({ afterMinutes, to, anyTime });
const rule = (steps: SignalStep[], repeatMinutes: number, controlMinutes: number): SignalRule => ({ steps, repeatMinutes, controlMinutes });
const review = (remind: number): SignalRule =>
  rule([at(0, ['acceptor']), at(remind, ['acceptor', 'chief', 'deputy'])], DAY, DAY);

export const DEFAULT_SIGNAL_RULES: SignalRules = {
  emergency: rule([
    at(0, ['duty_dispatcher', 'service_lead'], true),
    at(5, ['duty_dispatcher', 'service_lead', 'deputy', 'all_dispatchers'], true),
    at(10, ['director'], true),
  ], 10, 15),
  overdue: rule([at(0, ['chief']), at(HOUR, ['deputy']), at(HOUR, ['duty_dispatcher'])], 4 * HOUR, 2 * HOUR),
  notTaken: rule([at(0, ['master']), at(HOUR, ['service_lead'])], 4 * HOUR, HOUR),
  unclassified: rule([at(0, ['duty_dispatcher'], true), at(15, ['duty_dispatcher', 'dispatch_lead'])], 15, 15),
  review: review(DAY),
  reviewEmergency: review(4 * HOUR),
  notAccepted: rule([at(0, ['service_lead', 'duty_dispatcher']), at(HOUR, ['deputy', 'dispatch_lead'])], HOUR, HOUR),
  needsManual: rule([at(0, ['duty_dispatcher']), at(30, ['duty_dispatcher', 'service_lead'])], HOUR, HOUR),
  reportConfirm: rule([at(0, ['person']), at(HOUR, ['person'])], DAY, DAY),
  reportReview: rule([at(0, ['acceptor']), at(4 * HOUR, ['acceptor', 'chief', 'deputy'])], DAY, DAY),
  transferRequest: rule([at(0, ['chief', 'deputy'])], 4 * HOUR, 4 * HOUR),
  transferDispute: rule([at(0, ['duty_dispatcher']), at(HOUR, ['duty_dispatcher', 'dispatch_lead'])], HOUR, HOUR),
  outageCheck: rule([at(0, ['person']), at(HOUR, ['person', 'duty_dispatcher'])], 4 * HOUR, 4 * HOUR),
  // Сообщение жителя, которое программа не разобрала: в нём может быть что угодно, поэтому и ночью.
  unparsed: rule([at(0, ['duty_dispatcher'], true), at(5, ['duty_dispatcher', 'dispatch_lead'], true)], 10, 15),
  reviewDigestHours: 72,
  reviewEmergencyDigestHours: 12,
  digestAt: '09:00',
  workHours: { ...DEFAULT_HOURS, mode: 'schedule' },
};

const NAME: Record<SignalKind, RuleName> = {
  emergency: 'emergency', overdue: 'overdue', not_taken: 'notTaken', unclassified: 'unclassified', review: 'review',
  not_accepted: 'notAccepted', needs_manual: 'needsManual', report_confirm: 'reportConfirm', report_review: 'reportReview',
  transfer_request: 'transferRequest', transfer_dispute: 'transferDispute', outage_check: 'outageCheck', unparsed: 'unparsed',
};

/** Правило для вида сигнала; у приёмки аварийных работ — своё, короче. */
export function ruleOf(rules: SignalRules, kind: SignalKind, urgent = false): SignalRule {
  return rules[kind === 'review' && urgent ? 'reviewEmergency' : NAME[kind]];
}

/** Чего не проверяет форма договора: первая ступень — сразу, у аварии первая ступень и ночью, личные виды — только человеку. */
export function checkRules(r: SignalRules): void {
  checkHours(r.workHours);
  for (const name of Object.values(NAME)) {
    const { steps } = r[name];
    if (steps[0]!.afterMinutes !== 0) throw badRequest('Первая ступень сигнала должна идти сразу');
    if (steps.slice(1).some((s) => s.afterMinutes < 1)) throw badRequest('Между ступенями сигнала нужна хотя бы минута');
    const named = name === 'reportConfirm' || name === 'outageCheck';
    if (steps.some((s) => s.to.includes('person')) && !named) throw badRequest('«Названный сотрудник» здесь не подходит');
  }
  if (r.emergency.steps.some((s) => !s.anyTime)) throw badRequest('Аварийный сигнал должен приходить в любое время');
  if (r.reviewEmergency.steps[0]!.afterMinutes !== 0) throw badRequest('Первая ступень сигнала должна идти сразу');
}
