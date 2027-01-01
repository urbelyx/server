import type { Queryable } from '../../../db/pool.ts';
import { badRequest } from '../../../http/errors.ts';
import { EMERGENCY_NOW } from '../../dangers/index.ts';
import type { TaskStatus } from '../service/rules.ts';
import { SELECT, type ResolutionKind, type Task } from './tasks.ts';
import { IS_WAITING } from './waits.ts';

/** Охват по правам: службы (null — все) и/или «только назначенные мне»; очередь своих служб для «взять себе». */
export interface ListScope {
  serviceIds: string[] | null;
  assigneeId: string | null;
  /** Или службы, или свои: заместитель видит задачи службы и свои задачи в остальных. */
  either?: boolean;
  /** Свои — только в этих службах; не указано — в любых. */
  assigneeIn?: string[];
}

export interface TaskFilters {
  status?: TaskStatus[];
  q?: string;
  serviceId?: string;
  assigneeId?: string;
  unassigned?: boolean;
  houseId?: string;
  source?: 'manual' | 'call' | 'messenger';
  from?: string;
  to?: string;
  overdue?: boolean;
  outageId?: string;
  outageLink?: 'check' | 'linked';
  /** Без обращений, ждущих проверки связи с отключением. */
  noOutageCheck?: boolean;
  quiet?: boolean;
  needsAttention?: boolean;
  escalated?: boolean;
  emergency?: boolean;
  residentWaiting?: boolean;
  /** Отложенные: с действующим ожиданием. */
  waiting?: boolean;
  /** Как закрыта без выезда; repair — закрыта обычным порядком, то есть работа выполнена. */
  resolution?: ResolutionKind | 'repair';
  /** Только эти службы (очередь своих служб). */
  among?: string[];
  /** Идёт ли подбор исполнителя (такие нельзя «взять себе»). */
  offering?: boolean;
}

export interface TaskListQuery extends TaskFilters {
  scope: ListScope;
  sort?: 'created' | 'due';
  /** false — общее число не нужно: подсчёт закрытых за годы дороже самой страницы. */
  total?: boolean;
  limit: number;
  cursor?: string;
}

const OPEN = `status in ('new', 'assigned', 'in_progress')`;
/** Открытая, и авария по ней идёт. Сначала собираем их список (их единицы): проверять условие на каждой строке всей таблицы дорого. */
export const OPEN_EMERGENCY = `(id in (select nt.id from core.tasks nt where nt.${OPEN} and ${EMERGENCY_NOW('nt')}))`;

/** Сборщик условий: значения только параметрами. */
class Where {
  readonly parts: string[] = [];
  readonly values: unknown[] = [];
  add(sql: (n: (v: unknown) => string) => string): void {
    this.parts.push(sql((v) => `$${this.values.push(v)}`));
  }
  get sql(): string {
    return this.parts.length ? `where ${this.parts.join(' and ')}` : '';
  }
}

/** Текст, по которому ищут слова: адрес с помещением, заголовок, текст обращения. */
const HAYSTACK = `concat_ws(' ', address->>'text', address->>'premise', title, description)`;
const PHONE = `regexp_replace(coalesce(applicant_phone, ''), '\\D', '', 'g')`;

/**
 * Поиск: номер («1495», «№1495»); телефон — по последним 10 цифрам (8 и +7 одинаковы) или по хвосту от 4 цифр;
 * иначе все слова в любом порядке в адресе с помещением, заголовке или тексте («ленина 54» найдёт «Ленина, 12, кв. 54»).
 */
function search(w: Where, raw: string): void {
  const q = raw.trim();
  const number = /^№?\s*(\d{1,9})$/.exec(q);
  const digits = q.replace(/\D/g, '');
  const phoneLike = /^[\d\s()+-]+$/.test(q) && digits.length >= 4;
  const words = q.split(/[\s,.;]+/).filter(Boolean).slice(0, 8);
  const esc = (x: string) => `%${x.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  w.add((n) => {
    // Одни знаки препинания — слов нет: такое ничего не находит (кроме номера и телефона ниже).
    // Текст заявки собирается один раз, сколько бы слов ни искали.
    const any = words.length ? [`lower(${HAYSTACK}) like all (array(select lower(x) from unnest(${n(words.map(esc))}::text[]) x))`] : ['false'];
    if (number) any.push(`number = ${n(Number(number[1]))}`);
    if (phoneLike && digits.length >= 10) any.push(`right(${PHONE}, 10) = ${n(digits.slice(-10))}`);
    else if (phoneLike) any.push(`${PHONE} like ${n(`%${digits}`)}`);
    return `(${any.join(' or ')})`;
  });
}

function scope(w: Where, s: ListScope): void {
  if (s.either && s.serviceIds && s.assigneeId) {
    const own = s.assigneeIn;
    w.add((n) => `(service_id = any(${n(s.serviceIds)}::uuid[]) or (assignee_id = ${n(s.assigneeId)}${own ? ` and service_id = any(${n(own)}::uuid[])` : ''}))`);
    return;
  }
  if (s.serviceIds) w.add((n) => `service_id = any(${n(s.serviceIds)}::uuid[])`);
  if (s.assigneeId) w.add((n) => `assignee_id = ${n(s.assigneeId)}`);
}

/** Отборы списка (и счётчиков): всё, что пришло в запросе, через И. */
export function filters(w: Where, f: TaskFilters): void {
  if (f.status?.length) w.add((n) => `status = any(${n(f.status)}::text[])`);
  if (f.q) search(w, f.q);
  if (f.serviceId) w.add((n) => `service_id = ${n(f.serviceId)}`);
  if (f.among) w.add((n) => `service_id = any(${n(f.among)}::uuid[])`);
  if (f.assigneeId) w.add((n) => `assignee_id = ${n(f.assigneeId)}`);
  if (f.unassigned !== undefined) w.add(() => `assignee_id is ${f.unassigned ? '' : 'not '}null`);
  if (f.houseId) w.add((n) => `address->>'houseId' = ${n(f.houseId)}`);
  if (f.outageId) w.add((n) => `outage_id = ${n(f.outageId)}`);
  // Ждёт проверки — пока новая: отменённая или закрытая консультацией уже решена.
  if (f.outageLink) w.add((n) => `(outage_link = ${n(f.outageLink)} and (outage_link <> 'check' or status = 'new'))`);
  if (f.noOutageCheck) w.add(() => `outage_link is distinct from 'check'`);
  if (f.source) w.add((n) => `source_kind = ${n(f.source)}`);
  if (f.from) w.add((n) => `received_at >= ${n(f.from)}`);
  if (f.to) w.add((n) => `received_at < ${n(f.to)}`);
  w.add((n) => `quiet = ${n(f.quiet ?? false)}`);
  if (f.needsAttention !== undefined) w.add((n) => `needs_attention = ${n(f.needsAttention)}`);
  if (f.residentWaiting !== undefined) w.add((n) => `resident_waiting = ${n(f.residentWaiting)}`);
  if (f.waiting !== undefined) w.add(() => `${f.waiting ? '' : 'not '}${IS_WAITING('id')}`);
  if (f.resolution === 'repair') w.add(() => `status = 'closed' and resolution_kind is null`);
  else if (f.resolution) w.add((n) => `resolution_kind = ${n(f.resolution)}`);
  if (f.offering !== undefined) w.add(() => `${f.offering ? '' : 'not '}exists (select 1 from core.task_dispatch d
    where d.task_id = core.tasks.id and d.state in ('queued', 'waiting_shift', 'offering'))`);
  if (f.overdue !== undefined) w.add(() => `${f.overdue ? '' : 'not '}(${OPEN} and due_at < now())`);
  if (f.escalated !== undefined) w.add(() => `${f.escalated ? '' : 'not '}(escalation_level > 0 and ${OPEN})`);
  if (f.emergency !== undefined) w.add(() => `${f.emergency ? '' : 'not '}${OPEN_EMERGENCY}`);
}

type Cursor = [string, string, number?];

function decodeCursor(cursor: string | undefined): Cursor | null {
  if (!cursor) return null;
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Cursor;
    if (!Array.isArray(c) || typeof c[0] !== 'string' || typeof c[1] !== 'string') throw new Error();
    return c;
  } catch {
    throw badRequest('Неверная метка продолжения списка');
  }
}

const iso = (v: string) => new Date(v).toISOString();
const encode = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

/** Идущая авария — первой. В поиске это посчитано заранее (found.rank): строки заявки там уже нет. Нужно только порядку по сроку. */
const RANK = `(case when ${OPEN_EMERGENCY} then 0 else 1 end)`;
/** Порядок: новые сверху, либо срочные сверху (сначала идущие аварии, потом по сроку). */
const ORDER = {
  created: {
    rank: '0',
    by: () => 'created_at desc, id desc',
    after: (n: (v: unknown) => string, c: Cursor) => `(created_at, id) < (${n(c[0])}::timestamptz, ${n(c[1])}::uuid)`,
    cursor: (t: Task): Cursor => [iso(t.createdAt), t.id],
  },
  due: {
    rank: RANK,
    by: (rank: string) => `${rank}, due_at, id`,
    after: (n: (v: unknown) => string, c: Cursor, rank: string) =>
      `(${rank}, due_at, id) > (${n(c[2] ?? 1)}::int, ${n(c[0])}::timestamptz, ${n(c[1])}::uuid)`,
    cursor: (t: Task): Cursor => [iso(t.dueAt), t.id, t.emergency && ['new', 'assigned', 'in_progress'].includes(t.status) ? 0 : 1],
  },
};

type Order = (typeof ORDER)[keyof typeof ORDER];
interface Page { total?: number; rows: Task[] }
type Find = (db: Queryable, w: Where, order: Order, after: Cursor | null, count: number, withTotal: boolean) => Promise<Page>;

/** Без поиска: общее число (если нужно), потом строки страницы. */
const listed: Find = async (db, w, order, after, count, withTotal) => {
  const total = withTotal ? (await db.query<{ n: number }>(`select count(*)::int as n from core.tasks ${w.sql}`, w.values)).rows[0]!.n : undefined;
  if (after) w.add((n) => order.after(n, after, order.rank));
  const { rows } = await db.query<Task>(`${SELECT} ${w.sql} order by ${order.by(order.rank)} limit ${count}`, w.values);
  return { total, rows };
};

/** Поиск читает тексты всех заявок, поэтому общее число и номера страницы берёт за один проход, а строки — уже по номерам. */
const searched: Find = async (db, w, order, after, count, withTotal) => {
  const found = `select id, created_at, due_at, ${order.rank} as rank from core.tasks ${w.sql}`;
  const next = after ? `where ${order.after((v) => `$${w.values.push(v)}`, after, 'rank')}` : '';
  const { rows: page } = await db.query<{ total: number; ids: string[] }>(
    `with found as materialized (${found}) select (select count(*)::int from found) as total,
       array(select id from found ${next} order by ${order.by('rank')} limit ${count}) as ids`, w.values);
  const { rows } = await db.query<Task>(`${SELECT} where id = any($1::uuid[]) order by ${order.by(order.rank)}`, [page[0]!.ids]);
  return { total: withTotal ? page[0]!.total : undefined, rows };
};

/** Страница задач и общее число по тем же отборам (без него — total=false). */
export async function listTasks(db: Queryable, q: TaskListQuery): Promise<{ items: Task[]; nextCursor: string | null; total?: number }> {
  const order = ORDER[q.sort ?? 'created'];
  const w = new Where();
  scope(w, q.scope);
  filters(w, q);
  const { total, rows } = await (q.q ? searched : listed)(db, w, order, decodeCursor(q.cursor), Number(q.limit) + 1, q.total ?? true);
  const items = rows.slice(0, q.limit);
  const nextCursor = rows.length > q.limit ? encode(order.cursor(items[items.length - 1]!)) : null;
  return { items, nextCursor, ...(total !== undefined && { total }) };
}

export { Where, scope as scopeWhere };
