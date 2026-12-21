// Подсказка помощника (ИИ) для правил разбора. Правила главнее: подсказка берётся только там, где правила ничего не нашли,
// и только с уверенностью не ниже порога. Ответ помощника уже проверен ядром по спискам (assist.ts).
import type { Intent } from './intent.ts';
import type { ProblemKind } from './problem.ts';
import type { Hint } from './types.ts';

/** Порог для вида неисправности и «это жалоба». */
export const KIND_CONFIDENCE = 0.6;
/** Порог для намерений, которые меняют ход разговора (статус заявки, позвать человека, спасибо). */
export const INTENT_CONFIDENCE = 0.75;

const INTENTS: Partial<Record<Hint['intent'], Intent>> = { application_status: 'status', human: 'human', thanks: 'thanks' };

export function hintIntent(hint: Hint | null | undefined): Intent | null {
  return hint && hint.confidence >= INTENT_CONFIDENCE ? (INTENTS[hint.intent] ?? null) : null;
}

export function hintSaysProblem(hint: Hint | null | undefined): boolean {
  return Boolean(hint && hint.intent === 'problem' && hint.confidence >= KIND_CONFIDENCE);
}

export function hintKind(hint: Hint | null | undefined): ProblemKind | null {
  return hintSaysProblem(hint) ? hint!.problem : null;
}

export function hintReference(hint: Hint | null | undefined): string | null {
  return hint && hint.intent === 'question' && hint.confidence >= KIND_CONFIDENCE ? hint.reference : null;
}

export function hintHazard(hint: Hint | null | undefined): boolean {
  return Boolean(hint && hint.hazard && hint.confidence >= KIND_CONFIDENCE);
}

/** Помощник уверенно видит вопрос, а правила — только слова-приметы без вида неисправности («а батареи когда включат»). */
export function hintSaysQuestion(hint: Hint | null | undefined): boolean {
  return Boolean(hint && hint.intent === 'question' && hint.confidence >= INTENT_CONFIDENCE);
}
