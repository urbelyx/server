import type { PoolClient } from 'pg';
import { entriesFor, type JournalRow } from '../../journal/index.ts';
import { namesOf } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { titlesOf } from '../../services/index.ts';
import * as repo from '../repo/tasks.ts';
import { canView } from './access.ts';
import { notVisible } from './moved.ts';
import type { TaskStatus } from './rules.ts';

export interface HistoryItem {
  at: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus | null;
  assigneeName: string | null;
  serviceName: string | null;
  level: number | null;
  changes?: { field: string; from: string | null; to: string | null }[];
}

/** Журнал хранит «tasks.<действие>», наружу — короткое имя действия. */
const ACTION: Record<string, string> = { created: 'created', escalated: 'escalate', possible_emergency: 'emergency' };

const str = (v: unknown) => (typeof v === 'string' ? v : null);

function toItem(r: JournalRow, people: Map<string, string>, services: Map<string, string>): HistoryItem {
  const d = r.details;
  const short = r.action.replace(/^tasks\./, '');
  const assignee = str(d.assigneeId);
  const service = str(d.serviceId) ?? str(d.toServiceId);
  const created = short === 'created';
  const statusChange = !['created', 'escalated', 'classify', 'possible_emergency', 'note', 'edit'].includes(short) && !short.includes('signal') && !short.includes('emergency') && !short.startsWith('danger') && !short.startsWith('triage');
  return {
    at: new Date(r.at).toISOString(),
    action: ACTION[short] ?? short,
    actorId: r.actorId,
    actorName: r.actorId ? (people.get(r.actorId) ?? null) : null,
    fromStatus: statusChange ? (str(d.from) as TaskStatus | null) : null,
    toStatus: created ? (str(d.status) as TaskStatus | null) : statusChange ? (str(d.to) as TaskStatus | null) : null,
    assigneeName: assignee ? (people.get(assignee) ?? null) : null,
    serviceName: service ? (services.get(service) ?? null) : null,
    level: short === 'escalated' && typeof d.to === 'number' ? d.to : null,
    ...(short === 'edit' && Array.isArray(d.changes) ? { changes: d.changes as HistoryItem['changes'] } : {}),
  };
}

/** История задачи из журнала: кто, что и когда. Без текстов и телефонов — их в журнале нет. */
export async function history(db: PoolClient, me: Principal, id: string): Promise<{ items: HistoryItem[] }> {
  const task = await repo.getTask(db, id);
  if (!task || !canView(me, task)) throw await notVisible(db, me, task);
  const rows = await entriesFor(db, 'task', id);
  const ids = (k: string[]) => [...new Set(rows.flatMap((r) => k.map((x) => str(r.details[x]))).filter((v): v is string => !!v))];
  const people = await namesOf(db, [...new Set([...rows.map((r) => r.actorId).filter((v): v is string => !!v), ...ids(['assigneeId'])])]);
  const services = await titlesOf(db, ids(['serviceId', 'toServiceId']));
  return { items: rows.map((r) => toItem(r, people, services)) };
}
