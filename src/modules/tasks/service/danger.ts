// Опасность, о которой сказали по уже созданной заявке: правка, вид работ, житель, исполнитель, причины. Одно правило на все входы.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import {
  formerKind, formerKinds, heirOf, hush, knownThere, markOf, mergeInto, notPlain, openOf, placedOf, reportDangers, sharedOf, type FormerKind, type Reported, type Saying,
  type Source,
} from '../../dangers/index.ts';
import {
  ABOUT_PEOPLE, apart, detectHazards, HAZARD_ORDER, joinedMentions, newMentions, saidDangers, saidMentions, samePlace, saysNews, whereIs, worsens, worseWithoutName,
  type HazardKind, type Mention,
} from '../../hazard/index.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { dangerState, earlierWords, everNamed, lockSubject, lockTasks, markDanger, neighbours, recentWords, setHazard } from '../repo/dangers.ts';
import { emergencyActive } from '../repo/emergency.ts';
import { getTask, getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { closeDispatch } from './dispatch.ts';
import { wasHeard } from './heard.ts';
import { rematch, waitsCheck } from './outage-move.ts';
import { dropWaits } from './wait-end.ts';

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
  /** Чьи это слова; не указано — сотрудника. */
  source?: Source;
}

/**
 * Для сведений записи журнала: `{ ...(danger ?? {}) }`. hazard и dangers — прежними словами: журнал читает и предыдущая версия ядра,
 * если вернуться на неё. Точный вид и номера опасностей — в dangerKinds и dangerIds.
 */
export interface Danger {
  /** Главная из названных. */
  hazard: FormerKind;
  /** Все названные. */
  dangers: FormerKind[];
  dangerIds: string[];
  dangerKinds: HazardKind[];
}

/** Главная — та, из-за которой зовут людей, иначе самая страшная. */
export function dangerOf(list: Pick<Reported, 'id' | 'kind' | 'alert'>[]): Danger | null {
  const kinds = HAZARD_ORDER.filter((k) => list.some((d) => d.kind === k));
  if (!kinds.length) return null;
  const main = kinds.find((k) => list.some((d) => d.kind === k && d.alert)) ?? kinds[0]!;
  return { hazard: formerKind(main), dangers: formerKinds(kinds), dangerIds: list.map((d) => d.id), dangerKinds: kinds };
}

const kindsOf = (mentions: Mention[]): HazardKind[] => mentions.map((m) => m.kind);

/** Опасность не назвали, но слова о том, что стало хуже или пострадали люди, при идущей опасности — о ней. О какой, не видно: обо всех сразу. */
const aboutOpen = (open: HazardKind[], text: string, before: string[]): Mention[] =>
  (open.length && worseWithoutName(text, before) ? [...new Set(open)].map((kind) => ({ kind, place: null, also: false })) : []);

interface Heard {
  /** Недавние слова: вместе с новыми из них бывает видна опасность. */
  recent: string[];
  /** Всё, что о заявке уже говорили. */
  earlier: string[];
  /** Какие её опасности ещё не закончились. */
  open: HazardKind[];
}

function sayingOf(task: Task, next: Words, known: HazardKind[], h: Heard): Saying {
  const said = next.said ?? '';
  const mentions: Mention[] = [...saidMentions(said, known), ...joinedMentions(h.recent, said)];
  let worse = worsens(said) || saysNews(said, h.earlier, kindsOf(mentions));
  if (!mentions.length) {
    mentions.push(...aboutOpen(h.open, said, h.earlier));
    worse = mentions.length > 0;
  }
  // Работу, которую организация выдала сама, своим же описанием аварией не делаем.
  if (!task.fieldWork) {
    if (next.description !== undefined) {
      const before = [task.description, next.before ?? null];
      const texts = before.filter((t): t is string => t !== null);
      const written = newMentions(before, next.description, known);
      const alone = written.length ? [] : aboutOpen(h.open, next.description ?? '', texts);
      mentions.push(...written, ...alone);
      worse ||= alone.length > 0 || worsens(next.description, before) || (written.length > 0 && saysNews(next.description ?? '', texts, kindsOf(written)));
    }
    if (next.title !== undefined) {
      const had = detectHazards(task.title);
      const named = detectHazards(next.title).filter((k) => !had.includes(k) && !mentions.some((m) => m.kind === k));
      mentions.push(...named.map((kind) => ({ kind, place: null, also: false })));
    }
  }
  // Работу уже отметили выполненной, а об опасности говорят снова: ремонт не помог, об этом должны узнать все.
  worse ||= task.status === 'done';
  if (!mentions.length && next.reported) mentions.push({ kind: 'reported', place: null, also: false });
  return { mentions, worse, source: next.source ?? 'staff' };
}

/** Что когда-либо называли в этих заявках. */
async function namedIn(db: PoolClient, taskIds: string[]): Promise<HazardKind[]> {
  const kinds = new Set<HazardKind>();
  for (const id of new Set(taskIds)) for (const k of await everNamed(db, id)) kinds.add(k);
  return [...kinds];
}

const knownOf = async (db: PoolClient, task: Task, near: string[] = []): Promise<HazardKind[]> =>
  [...new Set([...(task.hazard ? [task.hazard] : []), ...(await namedIn(db, [task.id, ...near]))])];

/** Незаконченные опасности самой заявки, без «много обращений». */
export async function openKinds(db: PoolClient, taskId: string): Promise<HazardKind[]> {
  return (await openOf(db, taskId)).map((d) => d.kind).filter((k): k is HazardKind => k !== 'requests');
}

/** Всё названное уже ведёт та же авария, в точно том же месте: заявка просто повторила, что о ней известно. */
async function knownInAlarm(db: PoolClient, task: Task, fresh: string[]): Promise<boolean> {
  if (!task.emergencyGroup || !fresh.length) return false;
  const held = await placedOf(db, { subject: task.emergencyGroup });
  return knownThere(held.filter((d) => fresh.includes(d.id)), held.filter((d) => d.taskId !== task.id && d.open));
}

/**
 * Назвали опасность — завести или дополнить её запись, пометить задачу и вернуть сведения для журнала; ничего нового — null.
 * Строку задачи уже занял вызывающий.
 * Новая опасность при принятом или уже законченном сигнале: задача выходит в свою группу, и о ней по порядку зовёт новый сигнал.
 * Стало хуже — тот же сигнал снова зовёт всех; простой повтор узнаёт принявший (modules/signals). Объединённые человеком опасности
 * сама программа не разводит: новая тогда остаётся в той же аварии, и зовут о ней тоже всех. Снимает опасность только человек.
 * Версия задачи растёт: по старой карточке её не примут и не закроют (keepVersion — для записи исполнителя, она версию не меняет).
 */
export async function noticeDanger(db: PoolClient, task: Task, next: Words, keepVersion = false): Promise<Danger | null> {
  if (task.quiet || wasHeard(next.said ?? next.description)) return null;
  const said = next.said?.trim() ? next.said : null;
  const heard = { recent: said ? await recentWords(db, task.id, said, next.source === 'resident') : [], earlier: said ? await earlierWords(db, task.id) : [], open: await openKinds(db, task.id) };
  const saying = sayingOf(task, next, await knownOf(db, task, next.near), heard);
  if (!saying.mentions.length) return null;
  const s = await dangerState(db, task.id);
  const reported = await reportDangers(db, task, saying);
  // Заявка с названной опасностью — уже не «просто обращение» в общем счёте.
  await notPlain(db, task.id);
  const fresh = reported.filter((r) => r.fresh).map((r) => r.id);
  const known = s.heard && !s.resolved && (await knownInAlarm(db, task, fresh));
  if (known && !saying.worse) await hush(db, fresh, s.confirmed ? null : 'repeat');
  const split = s.resolved || (s.heard && fresh.length > 0 && !known && !(await sharedOf(db, task.id)).length);
  const mark = markOf(await openKinds(db, task.id))!;
  await markDanger(db, task.id, mark, split, !keepVersion);
  await dropWaits(db, task.orgId, [task.id]);
  // У аварии свой порядок: подбор останавливается, предложения отзываются.
  await closeDispatch(db, task.orgId, null, task.id, 'emergency');
  // Ждала проверки связи с отключением — это уже самостоятельная заявка. Счёт обращений по дому не меняется. При правке текста
  // и вида работ связь проверяет сам вызывающий: новых слов в задаче ещё нет.
  if (next.said && waitsCheck(task)) await rematch(db, { orgId: task.orgId, userId: null }, { ...task, hazard: mark, emergency: true }, task.address, task.description, false);
  return dangerOf(reported);
}

/**
 * Часть опасностей этих заявок закончилась или перешла: пометка — по самой страшной из оставшихся. leave — заявка, где ничего не осталось,
 * выходит из аварии и идёт обычным порядком.
 */
export async function markLeft(db: PoolClient, taskIds: string[], leave: boolean): Promise<void> {
  for (const id of taskIds) {
    const open = await openOf(db, id);
    await setHazard(db, id, markOf(open.map((d) => d.kind).filter((k): k is HazardKind => k !== 'requests')), leave && !open.length);
  }
}

/** Опасности двух событий одной правки — одной записью. */
export function bothDangers(a: Danger | null, b: Danger | null): Danger | null {
  if (!a || !b) return a ?? b;
  const kinds = HAZARD_ORDER.filter((k) => a.dangerKinds.includes(k) || b.dangerKinds.includes(k));
  return { hazard: a.hazard, dangers: formerKinds(kinds), dangerIds: [...new Set([...a.dangerIds, ...b.dangerIds])], dangerKinds: kinds };
}

/** То же, когда известен только номер задачи: сообщение жителя. near — другие заявки того же человека. */
export async function dangerSaid(db: PoolClient, taskId: string, text: string | null | undefined, near: string[] = []): Promise<Danger | null> {
  if (!text?.trim()) return null;
  const task = await getTaskForUpdate(db, taskId);
  return task ? noticeDanger(db, task, { said: text, near, source: 'resident' }) : null;
}

/** Какие опасности в словах, если читать их рядом с этими заявками; от самой страшной. */
export const dangersIn = async (db: PoolClient, taskId: string, text: string, near: string[] = []): Promise<HazardKind[]> =>
  saidDangers(text, await namedIn(db, [taskId, ...near]));

/**
 * Опасности в словах об этой самой заявке: и те, что видны только вместе с уже сказанным о ней («течёт с потолка», потом «прямо на щиток»).
 * Для заявки, которая закончена: открытой то же самое делает noticeDanger.
 */
export async function dangersAbout(db: PoolClient, taskId: string, text: string, by: { resident: boolean; near?: string[] }): Promise<HazardKind[]> {
  const alone = await dangersIn(db, taskId, text, by.near);
  return alone.length ? alone : kindsOf(joinedMentions(await recentWords(db, taskId, text, by.resident), text));
}

/** Есть ли в словах жителя о своей заявке опасность — до того, как решено, что делать с закрытой. near — другие его заявки. */
export const saysDanger = async (db: PoolClient, taskId: string, text: string, near: string[] = []): Promise<boolean> =>
  (await dangersAbout(db, taskId, text, { resident: true, near })).length > 0;

const active = () =>
  conflict('По заявке идёт авария. Сначала решите это в сигнале: «Авария устранена» или «Не авария»', 'emergency_active');

/**
 * Любое закрытие заявки кончило бы и сигнал. Есть ли ещё опасность, человек решает отдельно.
 * Вызывать, заняв строку задачи; несколько задач занимать по порядку номеров (id).
 */
export async function ensureNoEmergency(db: PoolClient, taskId: string): Promise<void> {
  if (await emergencyActive(db, taskId)) throw active();
}

/** Опасности других открытых заявок той же аварии. */
const beside = async (db: PoolClient, task: Task) =>
  (task.emergencyGroup ? await placedOf(db, { subject: task.emergencyGroup }) : []).filter((d) => d.taskId !== task.id && d.open);

/** Что названо в причине закрытия; null — о людях или «стало хуже»: это новость, даже если о такой опасности уже знают. */
async function closingMentions(db: PoolClient, task: Task, text: string): Promise<Mention[] | null> {
  const said = [...saidMentions(text, await knownOf(db, task)), ...joinedMentions(await recentWords(db, task.id, text, false), text)];
  if (!said.length) return said;
  return worsens(text) || said.some((m) => ABOUT_PEOPLE.includes(m.kind)) ? null : said;
}

/**
 * Открытая заявка того же дома, которая уже ведёт всё названное при закрытии в точно том же месте: второй раз людей не зовём.
 * Место неизвестно или другое, любое сомнение — null.
 */
export async function heldElsewhere(db: PoolClient, task: Task, text: string): Promise<{ taskId: string } | null> {
  const { houseId } = task.address;
  const said = houseId ? await closingMentions(db, task, text) : null;
  if (!said?.length) return null;
  const there = (await placedOf(db, { houseId: houseId! })).filter((d) => d.taskId !== task.id && d.open);
  const found = said.map((m) => there.find((d) => d.kind === m.kind && samePlace(whereIs(m.place, task.address), d.where)));
  return found.every((d) => d !== undefined) ? found[0]! : null;
}

/**
 * Причина или запись, с которой заявку закрывают, сама называет опасность — отказ: сигнал о закрытой заявке не откроется, а пометить
 * и закрыть нельзя. Опасность, которую уже несут другие открытые заявки той же аварии («дубль, о газе есть заявка»), не мешает, если
 * не названо другое место. Слова отказ не теряет: людей зовёт refused-words.ts, кроме случая heldElsewhere.
 */
export async function ensureNoDangerSaid(db: PoolClient, task: Task, text: string | null | undefined): Promise<void> {
  if (task.quiet || !text?.trim()) return;
  const said = await closingMentions(db, task, text);
  if (said?.length === 0) return;
  const near = await beside(db, task);
  if (said?.every((m) => near.some((d) => d.kind === m.kind && !apart(m.place, d.where)))) return;
  const held = await heldElsewhere(db, task, text);
  if (!held) throw conflict('В тексте названа опасность, заявку так не закрыть', 'emergency_active');
  const { number } = (await getTask(db, held.taskId))!;
  throw conflict(`Об этой опасности уже есть открытая заявка №${number}, второй раз людей не зовём. Чтобы закрыть эту, напишите причину `
    + `без описания опасности, например «Повтор заявки №${number}»`, 'emergency_active');
}

/**
 * Отмена лишней заявки той же аварии: её опасности дальше ведёт другая открытая заявка, история каждой остаётся, причина отмены —
 * основание. Вести некому, словами названо другое место или у человека нет прав на ту заявку — отказ.
 */
export async function passDangers(db: PoolClient, me: Principal, task: Task, reason: string): Promise<void> {
  if (!(await emergencyActive(db, task.id))) return;
  await lockSubject(db, task.id);
  if (!(await neighbours(db, task.id)).open) throw active();
  await lockTasks(db, (await beside(db, task)).map((d) => d.taskId));
  const others = await beside(db, task);
  const mine = (await placedOf(db, { taskId: task.id })).filter((d) => d.kind !== 'requests');
  for (const id of new Set(mine.map((d) => d.id))) {
    if (others.some((d) => d.id === id)) continue;
    const heir = heirOf(mine.filter((d) => d.id === id), others.filter((d) => allowsService(me, 'tasks.assign', d.serviceId)));
    if (!heir) throw active();
    await mergeInto(db, id, heir, me.userId, reason);
  }
  await notPlain(db, task.id, 'Заявку отменили');
}
