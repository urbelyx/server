import type { PoolClient } from 'pg';
import { entriesFor, type JournalRow } from '../../journal/index.ts';
import { namesOf } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { titlesOf } from '../../services/index.ts';
import { reasonsOf } from '../repo/handovers.ts';
import * as repo from '../repo/tasks.ts';
import { allows, canView } from './access.ts';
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
  people?: string[];
  /** Передача — причина словами, подбор — код. */
  reason: string | null;
  until?: string;
}

/** Ход подбора: кому предлагали, кто отказался. Видят те, кто назначает исполнителя. */
const DISPATCH = ['offered', 'offer_declined', 'offers_closed', 'dispatch_waiting', 'dispatch_alerted'];

/** Журнал хранит «tasks.<действие>», наружу — короткое имя действия. */
const ACTION: Record<string, string> = { created: 'created', escalated: 'escalate', possible_emergency: 'emergency',
  handover_requested: 'handover_request', handover_declined: 'handover_decline', handover_withdrawn: 'handover_withdraw',
  handover_kept: 'handover_keep', handover_closed: 'handover_close' };
/** Служебные записи для уведомлений: в истории они повторяли бы соседнюю строку. */
const HIDDEN = ['tasks.handover_worker', 'tasks.handover_emergency'];

type Reasons = Awaited<ReturnType<typeof reasonsOf>>;

/** Причина рядом с шагом: просьба, отказ, решение диспетчера. В журнале её нет — только номер передачи. */
function reasonOf(r: JournalRow, reasons: Reasons): string | null {
  const h = reasons.get(str(r.details.handoverId) ?? '');
  if (!h) return null;
  if (r.action === 'tasks.handover_requested') return h.reason;
  if (r.action === 'tasks.handover_declined') return h.answerReason;
  if (r.action === 'tasks.handover_kept' || r.action === 'tasks.transfer') return h.decisionReason;
  return null;
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const str = (v: unknown) => (typeof v === 'string' ? v : null);

function dispatchPart(short: string, d: Record<string, unknown>, people: Map<string, string>): Partial<HistoryItem> {
  if (!DISPATCH.includes(short)) return {};
  const names = list(d.personIds).map((id) => people.get(id)).filter((n): n is string => !!n);
  const [reason, until] = [str(d.reason), str(d.until)];
  return { ...(names.length ? { people: names } : {}), ...(reason ? { reason } : {}), ...(until ? { until } : {}) };
}

function toItem(r: JournalRow, people: Map<string, string>, services: Map<string, string>, reasons: Reasons): HistoryItem {
  const d = r.details;
  const short = r.action.replace(/^tasks\./, '');
  const assignee = str(d.assigneeId);
  const service = str(d.serviceId) ?? str(d.toServiceId);
  const created = short === 'created';
  const statusChange = !['created', 'escalated', 'classify', 'possible_emergency', 'note', 'edit', 'complexity', ...DISPATCH].includes(short) && !short.includes('signal') && !short.includes('emergency') && !short.startsWith('danger') && !short.startsWith('triage') && !short.startsWith('handover_');
  return {
    at: new Date(r.at).toISOString(),
    action: ACTION[short] ?? short,
    actorId: r.actorId,
    actorName: r.actorId ? (people.get(r.actorId) ?? null) : null,
    fromStatus: statusChange ? (str(d.from) as TaskStatus | null) : null,
    toStatus: created ? (str(d.status) as TaskStatus | null) : statusChange ? (str(d.to) as TaskStatus | null) : null,
    assigneeName: assignee ? (people.get(assignee) ?? null) : null,
    serviceName: service ? (services.get(service) ?? null) : null,
    reason: reasonOf(r, reasons),
    level: short === 'escalated' && typeof d.to === 'number' ? d.to : null,
    ...(short === 'edit' && Array.isArray(d.changes) ? { changes: d.changes as HistoryItem['changes'] } : {}),
    ...dispatchPart(short, d, people),
  };
}

/** История задачи из журнала: кто, что и когда. Без текстов и телефонов — их в журнале нет. */
export async function history(db: PoolClient, me: Principal, id: string): Promise<{ items: HistoryItem[] }> {
  const task = await repo.getTask(db, id);
  if (!task || !canView(me, task)) throw await notVisible(db, me, task);
  const reasons = await reasonsOf(db, id);
  const chooses = allows(me, 'tasks.assign', task);
  const rows = (await entriesFor(db, 'task', id)).filter((r) => !HIDDEN.includes(r.action) && (chooses || !DISPATCH.includes(r.action.replace(/^tasks\./, ''))));
  const ids = (k: string[]) => [...new Set(rows.flatMap((r) => k.map((x) => str(r.details[x]))).filter((v): v is string => !!v))];
  const people = await namesOf(db, [...new Set([...rows.map((r) => r.actorId).filter((v): v is string => !!v), ...ids(['assigneeId']), ...rows.flatMap((r) => list(r.details.personIds))])]);
  const services = await titlesOf(db, ids(['serviceId', 'toServiceId']));
  return { items: rows.map((r) => toItem(r, people, services, reasons)) };
}
