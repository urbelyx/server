// Как отчёт видят: автор, нынешний исполнитель, ответственные. Бывшему исполнителю данные заявки не отдаются.
import type { PoolClient } from 'pg';
import { forbidden, notFound } from '../../../http/errors.ts';
import { entriesFor, type JournalRow } from '../../journal/index.ts';
import { namesOf } from '../../people/index.ts';
import { allowsService, scopeOf, type Principal } from '../../rights/index.ts';
import { titlesOf } from '../../services/index.ts';
import { uploadedOf } from '../repo/photos.ts';
import * as repo from '../repo/reports.ts';
import { getTask, getTasks, type Task } from '../repo/tasks.ts';
import { allows, listScope } from './access.ts';
import { acceptorsFor, isInterested, mayAccept, mayRecheck, mayReview, type Acceptors } from './acceptors.ts';
import { notVisible } from './moved.ts';
import { hasStarted, timeline } from './report-assignment.ts';
import { changesSince, contentStamp } from './report-content.ts';
import { present } from './report-flow.ts';

const iso = (v: string | Date) => new Date(v).toISOString();
const isoOrNull = (v: string | null) => (v ? iso(v) : null);

/**
 * Заявка открыта полностью: своя или по праву. Свободная задача очереди сюда не входит, иначе прежний исполнитель,
 * чья заявка вернулась в очередь его службы, снова увидел бы в отчёте адрес и текст жителя.
 */
const seesTask = (me: Principal, task: Task): boolean => allows(me, 'tasks.view', task);

/** Отчёт виден автору, всем, кто видит заявку, и прежней службе отчёта. */
function mayRead(me: Principal, task: Task, r: repo.ReportRow): boolean {
  return r.authorId === me.userId || seesTask(me, task) || allowsService(me, 'tasks.view', r.serviceId);
}

type TaskNow = Pick<Task, 'serviceId' | 'assigneeId' | 'status'>;

/** Повторную проверку назначают, пока работа по заявке не закончена. */
export const stillOpen = (task: Pick<Task, 'status'>): boolean => ['new', 'assigned', 'in_progress'].includes(task.status);

const recheckable = (task: TaskNow, r: repo.ReportRow): boolean =>
  !!r.authorOffAt && repo.WAITING.includes(r.state) && stillOpen(task);

export function allowedActions(me: Principal, task: TaskNow, r: repo.ReportRow, complete: boolean, acceptors: Acceptors): string[] {
  const list: string[] = [];
  if (r.authorId === me.userId) {
    if (r.state === 'uploading' || (r.state === 'awaiting_review' && r.authorOffAt && !complete)) list.push('upload');
    if (r.state === 'awaiting_worker') list.push('confirm');
    if (r.state === 'rejected' && !r.superseded) list.push('correct');
  }
  if (!repo.WAITING.includes(r.state) || isInterested(me, { ...task, authorId: r.authorId })) return list;
  if (mayReview(me, task.serviceId)) {
    if (r.state === 'awaiting_worker') list.push('take_over');
    list.push('opinion');
  }
  if (mayAccept(me, task.serviceId)) {
    if (r.state === 'awaiting_review' && (complete || r.authorOffAt)) list.push('accept');
    list.push('reject');
  }
  if (recheckable(task, r) && mayRecheck(me, { ...task, authorId: r.authorId }, acceptors)) list.push('recheck');
  return list;
}

/** Кто работает по заявке сейчас и уже приступил — кроме самого автора отчёта. */
export function currentWorkStarted(task: Task, authorId: string, journal: JournalRow[]): boolean {
  if (!task.assigneeId || task.assigneeId === authorId) return false;
  return task.status === 'in_progress' || task.status === 'done' || hasStarted(journal, task.assigneeId);
}

interface Names {
  people: Map<string, string>;
  services: Map<string, string>;
  uploaded: Awaited<ReturnType<typeof uploadedOf>>;
  acceptors: Acceptors;
}

async function namesFor(db: PoolClient, me: Principal, rows: repo.ReportRow[], tasks: ReadonlyMap<string, Task>): Promise<Names> {
  const open = rows.map((r) => ({ r, task: tasks.get(r.taskId)! })).filter(({ r, task }) => recheckable(task, r));
  const people = rows.flatMap((r) => [r.authorId, r.opinionBy, r.decidedBy]).filter((v): v is string => !!v);
  return {
    people: await namesOf(db, [...new Set(people)]),
    services: await titlesOf(db, [...new Set(rows.map((r) => r.serviceId))]),
    uploaded: await uploadedOf(db, [...new Set(rows.flatMap((r) => r.photoIds))]),
    acceptors: await acceptorsFor(db, me, open.map(({ task }) => task.serviceId)),
  };
}

function toView(me: Principal, task: Task, r: repo.ReportRow, n: Names, journal?: JournalRow[]) {
  const here = present(n.uploaded, r);
  const open = seesTask(me, task);
  const name = (id: string | null) => (id ? (n.people.get(id) ?? null) : null);
  // Пока ждём работника, показываем разницу с заявкой на эту минуту: её могли изменить ещё раз.
  const changes = r.state === 'awaiting_worker' ? changesSince(r.seen, task) : r.changes;
  return {
    id: r.id, taskId: r.taskId, taskNumber: task.number, workTypeTitle: open ? task.workTypeTitle : null,
    authorId: r.authorId, authorName: name(r.authorId), serviceId: r.serviceId, serviceName: n.services.get(r.serviceId) ?? null,
    chainId: r.chainId, revision: r.revision, text: r.text, fieldResult: r.fieldResult, state: r.state, holdReason: r.holdReason,
    changes: open ? changes : [], contentStamp: open ? contentStamp(task) : null, otherWork: r.otherWork,
    photos: r.photoIds.map((id) => ({ id, uploaded: here.has(id) })), photosExpected: r.photoIds.length, photosUploaded: here.size, authorOffAt: isoOrNull(r.authorOffAt),
    performedAt: iso(r.performedAt), composedAt: iso(r.composedAt), sentAt: iso(r.sentAt), receivedAt: iso(r.receivedAt),
    clockSkewSeconds: Math.round((Date.parse(iso(r.receivedAt)) - Date.parse(iso(r.sentAt))) / 1000),
    ...(journal ? { timeline: timeline(journal, r), currentWorkStarted: currentWorkStarted(task, r.authorId, journal) } : {}),
    opinion: r.opinion, opinionByName: name(r.opinionBy), opinionAt: isoOrNull(r.opinionAt),
    decidedByName: name(r.decidedBy), decidedAt: isoOrNull(r.decidedAt), decisionNote: r.decisionNote,
    allowed: allowedActions(me, task, r, here.size >= r.photoIds.length, n.acceptors),
  };
}

export async function viewOne(db: PoolClient, me: Principal, id: string) {
  const r = await repo.getReport(db, id);
  const task = r && (await getTask(db, r.taskId));
  if (!r || !task || !mayRead(me, task, r)) throw notFound();
  return toView(me, task, r, await namesFor(db, me, [r], new Map([[task.id, task]])), await entriesFor(db, 'task', task.id));
}

/** Все отчёты заявки, новые сверху: удержанные, решённые и прежние версии. */
export async function listOfTask(db: PoolClient, me: Principal, taskId: string) {
  const task = await getTask(db, taskId);
  if (!task || !seesTask(me, task)) throw await notVisible(db, me, task);
  const { items, total } = await repo.listReports(db, { taskId, newestFirst: true, limit: 200 });
  const names = await namesFor(db, me, items, new Map([[task.id, task]]));
  const journal = items.length ? await entriesFor(db, 'task', taskId) : [];
  return { items: items.map((r) => toView(me, task, r, names, journal)), total };
}

export interface WaitingQuery {
  state?: repo.ReportState[];
  mine?: boolean;
  limit?: number;
}

/** Что ждёт: свои отчёты или отчёты своих служб. Ленту событий отдаёт только один отчёт. */
export async function listWaiting(db: PoolClient, me: Principal, q: WaitingQuery) {
  if (!scopeOf(me, 'tasks.view')) throw forbidden();
  const { items, total } = await repo.listReports(db, {
    states: q.state ?? repo.WAITING, limit: q.limit ?? 50, currentOnly: true,
    ...(q.mine ? { authorId: me.userId } : { scope: listScope(me) }),
  });
  const tasks = await getTasks(db, [...new Set(items.map((r) => r.taskId))]);
  const names = await namesFor(db, me, items, tasks);
  return { items: items.map((r) => toView(me, tasks.get(r.taskId)!, r, names)), total };
}
