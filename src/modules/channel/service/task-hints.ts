// Заявки, у которых вид работ не определён, — помощнику: он предложит вид, решит человек. Наружу уходят только обезличенные слова и только
// при включённой галочке aiSuggestions.
import type { PoolClient } from 'pg';
import { streetsInText } from '../../houses/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { unclassifiedAfter } from '../../tasks/index.ts';
import { workTypeTitles } from '../../worktypes/index.ts';
import { HINTS_SHARE, mayAsk } from './ai-budget.ts';
import { prepareForAssistant } from './privacy.ts';

export interface AssistantTasks {
  items: { taskId: string; text: string }[];
  workTypes: { id: string; title: string }[];
  next: number;
}

export async function tasksForAssistant(db: PoolClient, after: number, limit: number): Promise<AssistantTasks> {
  if (!(await getOrgSettings(db)).aiSuggestions || !(await mayAsk(db, HINTS_SHARE))) return { items: [], workTypes: [], next: after };
  const tasks = await unclassifiedAfter(db, after, limit);
  const items: AssistantTasks['items'] = [];
  for (const t of tasks) {
    const p = prepareForAssistant(t.text, await streetsInText(db, t.text));
    if (p.ok) items.push({ taskId: t.id, text: p.text });
  }
  return { items, workTypes: items.length ? await workTypeTitles(db) : [], next: tasks.at(-1)?.number ?? after };
}
