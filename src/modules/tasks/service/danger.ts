// Опасность, которую дописали в уже созданную заявку: правка описания, новый вид работ.
import type { PoolClient } from 'pg';
import { detectHazards, normalize, type HazardKind } from '../../hazard/index.ts';
import { setDanger } from '../repo/emergency.ts';
import { getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { closeDispatch } from './dispatch.ts';
import { rematch } from './outage-move.ts';

interface Text {
  title: string;
  description: string | null;
}

/** От самой опасной; «reported» — житель сказал, что опасно, без уточнения. */
const ORDER: HazardKind[] = ['gas', 'carbon_monoxide', 'trapped', 'medical', 'fire', 'electric_water', 'burst', 'explosion', 'lift_trapped', 'reported'];

const kindsOf = (t: Text) => new Set([...detectHazards(normalize(t.description)), ...detectHazards(normalize(t.title))]);

/**
 * Опасность, которой в прежнем тексте не было, или null. Сравниваются признаки, а не слова: «Не авария» человека правка
 * запятой не отменяет. Исчезли слова об опасности — прежняя пометка остаётся: снимает её только человек.
 * Тихая задача и работа, которую организация выдала сама, аварией не становятся.
 */
export function newDanger(task: Task, next: Partial<Text>): HazardKind | null {
  if (task.quiet || task.fieldWork) return null;
  const before = kindsOf(task);
  const after = kindsOf({ title: next.title ?? task.title, description: next.description === undefined ? task.description : next.description });
  return ORDER.find((k) => k !== 'reported' && k !== task.hazard && after.has(k) && !before.has(k)) ?? null;
}

/**
 * Житель дописал к своей заявке. Это новое сообщение, а не правка: сравниваем с пометкой задачи, а не с прежним текстом.
 * Работа уже сдана — прежняя авария закончена, поэтому и та же опасность считается новой.
 */
export async function dangerFromResident(db: PoolClient, actorId: string | null, taskId: string, text: string): Promise<HazardKind | null> {
  const kinds = detectHazards(normalize(text));
  if (!kinds.length) return null;
  const task = await getTaskForUpdate(db, taskId);
  if (!task || task.quiet || task.fieldWork) return null;
  const danger = kinds.find((k) => k !== task.hazard || task.status === 'done') ?? null;
  if (!danger) return null;
  await raiseDanger(db, task, danger, actorId);
  // Ждала проверки связи с отключением — это уже не отключение, а самостоятельная заявка. Счёт обращений по дому не меняется.
  if (task.status === 'new' && task.outage?.link === 'check') {
    await rematch(db, { orgId: task.orgId, userId: actorId }, { ...task, hazard: danger }, task.address, task.description, false);
  }
  return danger;
}

/** Пометить задачу, предложения исполнителям отозвать: у аварии свой порядок. Сигнал откроет проверка сигналов по отметке hazard в журнале — её пишет вызывающий. */
export async function raiseDanger(db: PoolClient, task: Task, danger: HazardKind, actorId: string | null): Promise<void> {
  const stored = task.hazard && ORDER.indexOf(task.hazard) < ORDER.indexOf(danger) ? task.hazard : danger;
  await setDanger(db, task.id, danger, stored);
  await closeDispatch(db, task.orgId, actorId, task.id, 'emergency');
}
