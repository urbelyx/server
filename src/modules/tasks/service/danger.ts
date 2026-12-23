// Опасность, которую дописали в уже созданную заявку: правка описания, новый вид работ.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import { detectHazards, normalize, type HazardKind } from '../../hazard/index.ts';
import { dangerUntaken, setDanger } from '../repo/emergency.ts';
import { getTaskForUpdate, type Task } from '../repo/tasks.ts';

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
export async function dangerFromResident(db: PoolClient, taskId: string, text: string): Promise<HazardKind | null> {
  const kinds = detectHazards(normalize(text));
  if (!kinds.length) return null;
  const task = await getTaskForUpdate(db, taskId);
  if (!task || task.quiet || task.fieldWork) return null;
  const danger = kinds.find((k) => k !== task.hazard || task.status === 'done') ?? null;
  if (danger) await raiseDanger(db, task, danger);
  return danger;
}

/** Пометить задачу. Сигнал откроет проверка сигналов по отметке hazard в журнале — её пишет вызывающий. */
export async function raiseDanger(db: PoolClient, task: Task, danger: HazardKind): Promise<void> {
  const stored = task.hazard && ORDER.indexOf(task.hazard) < ORDER.indexOf(danger) ? task.hazard : danger;
  await setDanger(db, task.id, danger, stored);
}

/**
 * Отчёт о прежней работе не закрывает заявку, пока об опасности в ней никто не позаботился (решение владельца 23.12.2026).
 * Вызывать под блокировкой задачи: дописать опасность можно только под ней же.
 */
export async function ensureDangerTaken(db: PoolClient, taskId: string): Promise<void> {
  if (await dangerUntaken(db, taskId)) {
    throw conflict('В заявке есть сообщение об опасности, и сигнал о нём ещё никто не принял. Сначала примите сигнал, потом закрывайте заявку. Отчёт и фото сохранены', 'danger_not_taken');
  }
}
