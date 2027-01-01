// Помощник (ИИ) для разбора текста жителя. Ядро кладёт в очередь обезличенный текст и списки ярлыков; программа ai
// забирает запрос, спрашивает ИИ-сервис и возвращает ярлыки. Решает ядро: ответ проверяется по спискам и порогам,
// а в разговоре правила главнее (engine-hint.ts). Нет ответа за AI_WAIT_MS — житель получает ответ по правилам.
// Разбор диалога не ждёт ИИ внутри запроса: пока ждём, разбор откладывается (дальше — шаги очереди бота).
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { notFound } from '../../../http/errors.ts';
import { handOver, longPoll, type Caller } from '../../../http/long-poll.ts';
import { streetsInText } from '../../houses/index.ts';
import { menuTopics } from '../../reference/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import * as repo from '../repo/ai-requests.ts';
import { addCall } from '../repo/ai-budget.ts';
import type { DialogRow } from '../repo/dialogs.ts';
import { mayAsk } from './ai-budget.ts';
import { intentOf } from './intent.ts';
import { PROBLEM_KINDS, type ProblemKind } from './problem-words.ts';
import { prepareForAssistant } from './privacy.ts';
import { normalize } from './text.ts';
import type { DialogState, Hint } from './types.ts';

/**
 * Сколько житель ждёт помощника сверх паузы на дописывание. 21.12 на 207: средний ответ 3,2 с, но при 11–12 с не успевали
 * 13 % запросов набора и 3 из 4 живых; потолок 20 с владелец принял 04.12 («ИИ жителю ≤20 с»).
 */
export const AI_WAIT_MS = 20_000;
/** Запрос никто не забрал дольше этого — помощник не работает, новые запросы не ставим (житель не ждёт зря). */
const SILENT_MS = 30_000;
const TICK_MS = 500;
/** Столько последних запросов подряд без ответа вовремя — помощник тормозит (21.12: ИИ-сервис отвечал 15–60 с). */
const SLOW_RUN = 3;
/** Пока помощник тормозит, житель его не ждёт; раз в это время уходит пробный запрос, чтобы заметить, что он ожил. */
const PROBE_MS = 60_000;
/**
 * Столько раз за сутки ИИ разбирает слова одного жителя. Дальше ему отвечают правила, опасность слышат по-прежнему: её разбирают раньше ИИ.
 * Это около 24 000 токенов ключа, 2,4 % суточного предела: один человек не оставит без ИИ остальных, а самому ему для любой аварии хватит.
 */
export const ONE_PERSON_A_DAY = 60;

export const INTENT_LABELS: { code: Hint['intent']; title: string }[] = [
  { code: 'problem', title: 'Сообщает о неисправности, протечке, отсутствии воды, тепла, света или об опасности сейчас — в квартире, доме, подъезде, во дворе' },
  { code: 'question', title: 'Спрашивает информацию (оплата, показания, график, телефоны, когда дадут воду) и не сообщает о неисправности' },
  { code: 'application_status', title: 'Спрашивает про уже поданную заявку или жалуется, что никто не пришёл' },
  { code: 'human', title: 'Хочет поговорить с живым человеком, диспетчером' },
  { code: 'thanks', title: 'Только благодарность или вежливость' },
  { code: 'no_problem', title: 'Говорит, что всё в порядке или проблема ушла' },
  { code: 'other', title: 'Другое или непонятно' },
];
const INTENT_CODES = new Set<string>(INTENT_LABELS.map((l) => l.code));
const PROBLEM_LABELS = (Object.keys(PROBLEM_KINDS) as ProblemKind[]).map((code) => ({ code, title: PROBLEM_KINDS[code].title }));

export type AssistStep = { wait: true } | { wait: false; hint: Hint | null };
const none: AssistStep = { wait: false, hint: null };

/**
 * Перед разбором накопленного текста: есть готовый ответ помощника — подсказка; ждём ответа — отложить;
 * иначе поставить запрос (если галочка включена, помощник работает и текст можно обезличить).
 * Слова об опасности сюда не доходят: их разбирают раньше и помощника о них не спрашивают (process.ts, flush).
 */
export async function assist(db: PoolClient, orgId: string, row: DialogRow, state: DialogState, mayWait = true): Promise<AssistStep> {
  const batch = row.pending.length;
  if (batch === 0 || !(await getOrgSettings(db)).residentAi) return none;
  const text = row.pending.join('\n');
  const cur = state.ai;
  if (cur && cur.batch === batch) {
    const r = await repo.getRequest(db, cur.id);
    if (r?.status === 'answered') return { wait: false, hint: r.result as Hint };
    const left = r ? new Date(r.deadlineAt).getTime() - Date.now() : 0;
    if (mayWait && r && (r.status === 'waiting' || r.status === 'taken') && left > 0) {
      await repo.deferDialog(db, row.id, state, left);
      return { wait: true };
    }
    return none;
  }
  if (!mayWait || (await repo.assistantSilent(db, SILENT_MS))) return none;
  // Команды и короткие ответы правила понимают сами («отмена», «да», «спасибо») — помощника не ждём.
  if (row.pending.every((t) => intentOf(normalize(t)) !== null)) return none;
  // Предел расхода на сутки исчерпан — дальше только правила.
  if (!(await mayAsk(db))) return none;
  if ((await repo.askedLastDay(db, row.id)) >= ONE_PERSON_A_DAY) return none;
  const prepared = prepareForAssistant(text, await streetsInText(db, text));
  if (!prepared.ok) return none;
  if (await repo.assistantSlow(db, SLOW_RUN)) {
    // Тормозит: ответ по правилам сразу; пробный запрос без ожидания — успеет вовремя, и следующий житель снова ждёт ИИ.
    if (!(await repo.requestedWithin(db, PROBE_MS))) {
      await repo.insertRequest(db, { orgId, dialogId: row.id, batch, text: prepared.text, waitMs: AI_WAIT_MS });
    }
    return none;
  }
  const id = await repo.insertRequest(db, { orgId, dialogId: row.id, batch, text: prepared.text, waitMs: AI_WAIT_MS });
  const next: DialogState = { ...state, ai: { id, batch } };
  await repo.deferDialog(db, row.id, next, AI_WAIT_MS);
  row.state = next;
  return { wait: true };
}

async function takeDue(db: PoolClient, limit: number) {
  const rows = await repo.takeWaiting(db, limit);
  if (rows.length === 0) return [];
  const references = (await menuTopics(db)).map((t) => ({ code: t.code, title: t.title.slice(0, 160) }));
  return rows.map((r) => ({
    id: r.id, purpose: 'resident_text' as const, text: r.text, intents: INTENT_LABELS, problems: PROBLEM_LABELS, references,
    deadlineAt: new Date(r.deadlineAt).toISOString(),
  }));
}

/** Длинный опрос помощника: ждущие запросы со списками ярлыков организации. */
export const takeRequests = (pool: pg.Pool, orgId: string, waitSec: number, limit: number, caller: Caller) =>
  longPoll(caller, waitSec, TICK_MS, () => withOrg(pool, orgId, async (db) => handOver(caller, await takeDue(db, limit))));

export interface AiAnswer {
  ok: boolean;
  result?: { intent: string; problem: string | null; hazard: boolean; reference: string | null; confidence: number };
  error?: string;
  model?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** Ярлык только из списков ядра; иначе ответ не принимается. */
async function checkLabels(db: PoolClient, r: NonNullable<AiAnswer['result']>): Promise<Hint | null> {
  if (!INTENT_CODES.has(r.intent)) return null;
  if (r.problem !== null && !(r.problem in PROBLEM_KINDS)) return null;
  if (r.reference !== null && !(await menuTopics(db)).some((t) => t.code === r.reference)) return null;
  return {
    intent: r.intent as Hint['intent'], problem: r.intent === 'problem' ? (r.problem as ProblemKind | null) : null, hazard: r.hazard,
    reference: r.intent === 'question' ? r.reference : null, confidence: r.confidence,
  };
}

/** Ответ помощника. Успел — диалог разбирается на ближайшем шаге очереди бота (не через AI_WAIT_MS). */
export async function acceptAnswer(db: PoolClient, orgId: string, id: string, a: AiAnswer): Promise<{ accepted: boolean }> {
  const hint = a.ok && a.result ? await checkLabels(db, a.result) : null;
  const ok = a.ok && hint !== null;
  const error = ok ? null : (a.error ?? (a.ok ? 'bad_label' : 'failed'));
  const row = await repo.saveAnswer(db, id, {
    ok, result: hint, error, model: a.model ?? null, latencyMs: a.latencyMs ?? null, inputTokens: a.inputTokens ?? null, outputTokens: a.outputTokens ?? null,
  });
  if (!row) {
    if (!(await repo.requestExists(db, id))) throw notFound();
    return { accepted: false };
  }
  await addCall(db, orgId, { purpose: 'resident', error, inputTokens: a.inputTokens, outputTokens: a.outputTokens });
  if (row.status === 'answered' || row.status === 'failed') await repo.wakeDialog(db, row.dialogId);
  return { accepted: row.status === 'answered' };
}
