// Разбор пачки без помощника (ИИ не отвечает): те же правила, что в личном диалоге. Осторожнее: берём только ясный вид
// неисправности или явную опасность; вопросы, объявления и «вода уже есть» жалобой не считаются.
import { withoutOldRuptures } from '../../../hazard/index.ts';
import { detectHazard, type HazardKind } from '../hazard.ts';
import { isAllClear, kindTitle, problemKind, type ProblemKind } from '../problem.ts';
import { looksLikeQuestion, normalize } from '../text.ts';
import type { BatchResult, TopicState } from './fold.ts';
import { ALWAYS_HAZARD } from './labels.ts';
import { agreement } from './text.ts';

const NOTICE = /уважаемые|планов\p{L}* (?:работ|отключ)|будет отключ|завтра|объявлени|с \d{1,2} (?:\d{2} )?до \d{1,2}/u;
const HAZARD_PROBLEM: Partial<Record<HazardKind, ProblemKind>> = { gas: 'gas', explosion: 'explosion', burst: 'pipe_leak', flood: 'pipe_leak', lift_trapped: 'lift_failure' };

export function rulesResult(messages: { n: number; text: string }[], known: Map<string, TopicState>): BatchResult {
  const out: BatchResult = { messages: [], topics: [] };
  const active = [...known].filter(([, t]) => t.status === 'open' || t.status === 'task');
  let last: string | null = active.length === 1 ? active[0]![0] : null;
  const refOf = (problem: ProblemKind | null, hazard: boolean): string => {
    const topic = out.topics.find((t) => t.problem === problem);
    if (topic) {
      topic.hazard ||= hazard;
      return topic.ref;
    }
    const old = [...known].find(([, t]) => t.problem === problem && t.status !== 'closed');
    const ref = old?.[0] ?? `new${out.topics.filter((t) => t.ref.startsWith('new')).length + 1}`;
    out.topics.push({ ref, problem, hazard, summary: old?.[1].summary || (problem ? kindTitle(problem) : 'Жители пишут об опасности'),
      present: true, resolved: false, zone: old?.[1].zone ?? 'unclear', confidence: 0.7 });
    return ref;
  };
  for (const m of messages) {
    const n = normalize(m.text);
    if (agreement(m.text)) {
      out.messages.push({ n: m.n, kind: last ? 'complaint' : 'other', topic: last });
      continue;
    }
    // Текст как написан: по запятым видно, что «в прошлом году обещали ремонт, прорвало стояк» — о двух разных вещах.
    const danger = detectHazard(m.text);
    let kind = problemKind(danger ? m.text : withoutOldRuptures(m.text)) ?? (danger ? (HAZARD_PROBLEM[danger] ?? null) : null);
    // «Газом не пахнет», «в новостях взорвался»: вид узнан по словам, но правила опасности это отвергли.
    if (kind && ALWAYS_HAZARD.has(kind) && !danger) kind = null;
    if ((!kind && !danger) || isAllClear(m.text) || (!danger && (looksLikeQuestion(m.text) || NOTICE.test(n)))) {
      out.messages.push({ n: m.n, kind: 'other', topic: null });
      continue;
    }
    if (out.topics.length >= 9) break;
    last = refOf(kind, danger !== null);
    out.messages.push({ n: m.n, kind: danger ? 'hazard' : 'complaint', topic: last });
  }
  return out;
}
