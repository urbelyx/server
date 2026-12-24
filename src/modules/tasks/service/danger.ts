// Опасность, о которой сказали по уже созданной заявке: правка, вид работ, житель, исполнитель, причины. Одно правило на все входы.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import { detectHazards, HAZARD_ORDER, newDangers, normalize, saidDangers, type HazardKind } from '../../hazard/index.ts';
import { ABOUT_PEOPLE, carriedByOthers, dangerState, everNamed, hasNeighbours, lockSubject, markDanger, setHazard } from '../repo/dangers.ts';
import { emergencyActive } from '../repo/emergency.ts';
import { getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { closeDispatch } from './dispatch.ts';
import { noPlace } from './no-place.ts';
import { rematch, waitsCheck } from './outage-move.ts';

/** Что изменилось или сказано. Правка сравнивается с прежним текстом, сказанное — всегда новое упоминание. */
export interface Words {
  title?: string;
  description?: string | null;
  /** Прежний вид этого текста, кроме описания задачи. */
  before?: string | null;
  said?: string | null;
  /** Об опасности сказали, а какая — из слов не видно. */
  reported?: boolean;
  /** Другие заявки того же человека: «запах ещё чувствуется» понятно и по опасности, которую он называл в них. */
  near?: string[];
}

/** Для сведений записи журнала: `{ ...(danger ?? {}) }`. По ним открывается сигнал и меняется dangerAt. */
export interface Danger {
  /** Главная из названных. */
  hazard: HazardKind;
  /** Все названные. */
  dangers: HazardKind[];
}

const worst = (kinds: HazardKind[]): HazardKind => HAZARD_ORDER.find((k) => kinds.includes(k)) ?? kinds[0]!;

function kindsOf(task: Task, next: Words, known: HazardKind[]): HazardKind[] {
  const found: HazardKind[] = saidDangers(next.said ?? '', known);
  // Работу, которую организация выдала сама, своим же описанием аварией не делаем.
  if (!task.fieldWork) {
    if (next.title !== undefined) {
      const had = detectHazards(normalize(task.title));
      found.push(...detectHazards(normalize(next.title)).filter((k) => !had.includes(k)));
    }
    if (next.description !== undefined) found.push(...newDangers([task.description, next.before ?? null], next.description, known));
  }
  if (!found.length && next.reported) return ['reported'];
  return HAZARD_ORDER.filter((k) => found.includes(k));
}

/** Что когда-либо называли в этих заявках. */
async function namedIn(db: PoolClient, taskIds: string[]): Promise<HazardKind[]> {
  const kinds = new Set<HazardKind>();
  for (const id of new Set(taskIds)) for (const k of await everNamed(db, id)) kinds.add(k);
  return [...kinds];
}

const knownOf = async (db: PoolClient, task: Task, near: string[] = []): Promise<HazardKind[]> =>
  [...new Set([...(task.hazard ? [task.hazard] : []), ...(await namedIn(db, [task.id, ...near]))])];

/**
 * Назвали опасность — пометить задачу и вернуть сведения для журнала; ничего нового — null. Строку задачи уже занял вызывающий,
 * запись в журнал с этими сведениями он делает в той же транзакции: по ней сигнал и узнаёт о новом упоминании.
 * Аварию уже устранили или её сигнал приняли, а о такой опасности там не знают, — задача выходит в свою группу, и о ней сообщит
 * новый сигнал. Иначе сигнал прежний, но закончить его по старой карточке нельзя. Снимает опасность только человек.
 * Версия задачи растёт: по старой карточке её не примут и не закроют (keepVersion — для записи исполнителя, она версию не меняет).
 */
export async function noticeDanger(db: PoolClient, task: Task, next: Words, keepVersion = false): Promise<Danger | null> {
  if (task.quiet) return null;
  const dangers = kindsOf(task, next, await knownOf(db, task, next.near));
  if (!dangers.length) return null;
  const s = await dangerState(db, task.id);
  const isKnown = (k: HazardKind) => s.own.includes(k) || (s.near.includes(k) && !ABOUT_PEOPLE.includes(k));
  const split = s.resolved || (s.heard && !dangers.every(isKnown));
  const stored = worst([...dangers, ...(task.hazard && !s.resolved ? [task.hazard] : [])]);
  await markDanger(db, task.id, stored, split, !keepVersion);
  // У аварии свой порядок: подбор останавливается, предложения отзываются.
  await closeDispatch(db, task.orgId, null, task.id, 'emergency');
  const hazard = dangers.find((k) => !s.own.includes(k)) ?? dangers[0]!;
  // Ждала проверки связи с отключением — это уже самостоятельная заявка. Счёт обращений по дому не меняется. При правке текста
  // и вида работ связь проверяет сам вызывающий: новых слов в задаче ещё нет.
  if (next.said && waitsCheck(task)) await rematch(db, { orgId: task.orgId, userId: null }, { ...task, hazard: stored }, task.address, task.description, false);
  return { hazard, dangers };
}

/**
 * У заявки с живой аварией исправили дом. Принявший сигнал поехал бы по прежнему адресу, а соседи по группе — о другом доме:
 * заявка выходит со своими опасностями, о новом месте зовёт новый сигнал, прежний остаётся за остальными.
 * Ещё никто не принял и заявка одна — сигнал тот же, но закончить его по старой карточке нельзя. Адреса до этого не было вовсе —
 * тоже тот же: принявший его и ждал.
 * left — заявка была в группе только из-за числа обращений по прежнему дому: дальше она обычная.
 */
export async function dangerMoved(db: PoolClient, task: Task): Promise<{ danger: Danger | null; left: boolean }> {
  const none = { danger: null, left: false };
  if (task.quiet || !(await emergencyActive(db, task.id))) return none;
  const s = await dangerState(db, task.id);
  const neighbours = await hasNeighbours(db, task.id);
  const dangers = HAZARD_ORDER.filter((k) => s.own.includes(k));
  if (!dangers.length) {
    if (neighbours) await setHazard(db, task.id, null, true);
    return { danger: null, left: neighbours };
  }
  await markDanger(db, task.id, dangers[0]!, !noPlace(task.address) && (s.heard || neighbours), true);
  return { danger: { hazard: dangers[0]!, dangers }, left: false };
}

/** Опасности двух событий одной правки — одной записью. */
export function bothDangers(a: Danger | null, b: Danger | null): Danger | null {
  if (!a || !b) return a ?? b;
  return { hazard: a.hazard, dangers: HAZARD_ORDER.filter((k) => a.dangers.includes(k) || b.dangers.includes(k)) };
}

/** То же, когда известен только номер задачи: сообщение жителя, отчёт отключённого сотрудника. near — другие заявки того же человека. */
export async function dangerSaid(db: PoolClient, taskId: string, text: string | null | undefined, near: string[] = []): Promise<Danger | null> {
  if (!text?.trim()) return null;
  const task = await getTaskForUpdate(db, taskId);
  return task ? noticeDanger(db, task, { said: text, near }) : null;
}

/** Какие опасности в словах, если читать их рядом с этими заявками; от самой страшной. */
export const dangersIn = async (db: PoolClient, taskId: string, text: string, near: string[] = []): Promise<HazardKind[]> =>
  saidDangers(text, await namedIn(db, [taskId, ...near]));

/** Есть ли в словах опасность — до того, как решено, что делать с закрытой заявкой. */
export const saysDanger = async (db: PoolClient, taskId: string, text: string, near: string[] = []): Promise<boolean> =>
  (await dangersIn(db, taskId, text, near)).length > 0;

const active = () =>
  conflict('По заявке идёт авария. Сначала решите это в сигнале: «Авария устранена» или «Не авария»', 'emergency_active');

/**
 * Любое закрытие заявки кончило бы и сигнал. Есть ли ещё опасность, человек решает отдельно.
 * Вызывать, заняв строку задачи; несколько задач занимать по порядку номеров (id).
 */
export async function ensureNoEmergency(db: PoolClient, taskId: string): Promise<void> {
  if (await emergencyActive(db, taskId)) throw active();
}

/**
 * Причина или запись, с которой заявку закрывают, сама называет опасность — отказ с объяснением: сигнал о закрытой заявке не откроется,
 * а пометить и закрыть нельзя. Опасность, которую уже несут другие открытые заявки той же аварии («дубль, о газе есть заявка»), не мешает.
 */
export async function ensureNoDangerSaid(db: PoolClient, task: Task, text: string | null | undefined): Promise<void> {
  if (task.quiet || !text?.trim()) return;
  const said = saidDangers(text, await knownOf(db, task));
  if (!said.length) return;
  const { near } = await dangerState(db, task.id);
  if (said.every((k) => near.includes(k) && !ABOUT_PEOPLE.includes(k))) return;
  throw conflict('В тексте названа опасность, заявку так не закрыть. Допишите её в описание заявки: уйдёт сигнал об аварии. '
    + 'Если опасности уже нет, так и напишите', 'emergency_active');
}

/** Отмена: лишнюю заявку той же аварии убрать можно, пока опасность остаётся в другой открытой. */
export async function ensureCancellable(db: PoolClient, taskId: string): Promise<void> {
  if (!(await emergencyActive(db, taskId))) return;
  await lockSubject(db, taskId);
  if (!(await carriedByOthers(db, taskId))) throw active();
}
