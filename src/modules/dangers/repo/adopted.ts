// Записи, которые ядро переносит из учёта предыдущей версии: время в них — прежнее, а не время переноса.
import type { Queryable } from '../../../db/pool.ts';
import { insertDanger, type EndedHow, type NewDanger } from './dangers.ts';

export interface Former extends NewDanger {
  /** Первое и последнее упоминание. */
  foundAt: Date;
  lastAt: Date;
}

/** Идущая опасность. Звать по ней ещё не звали (news) — время вызова нынешнее. */
export async function insertFormer(db: Queryable, f: Former): Promise<void> {
  const { id } = await insertDanger(db, f);
  await db.query(
    `with d as (update core.dangers set found_at = $2, last_at = $3, alert_at = case when untold = 'alert' then alert_at else $2 end where id = $1)
     update core.danger_reports set first_at = $2, last_at = $3 where danger_id = $1`, [id, f.foundAt.toISOString(), f.lastAt.toISOString()]);
}

/** О ней сказали ещё раз, и предыдущая версия об этом уже сообщила. */
export async function saidBefore(db: Queryable, dangerId: string, taskId: string, at: Date): Promise<void> {
  await db.query(
    `with d as (update core.dangers set last_at = greatest(last_at, $3) where id = $1 and ended_at is null)
     update core.danger_reports set last_at = greatest(last_at, $3) where danger_id = $1 and task_id = $2 and left_at is null`, [dangerId, taskId, at.toISOString()]);
}

export interface FormerEnd {
  how: EndedHow;
  by: string | null;
  at: Date;
  basis: string;
}

/** Закончена до переноса. Сотрудника, которого в базе уже нет, не указываем. */
export async function endFormer(db: Queryable, dangerId: string, e: FormerEnd): Promise<void> {
  await db.query(
    `update core.dangers set ended_at = greatest(last_at, $2), ended_how = $3, ended_by = (select p.id from core.people p where p.id = $4), basis = $5, untold = null, repeat_at = null
     where id = $1 and ended_at is null`, [dangerId, e.at.toISOString(), e.how, e.by, e.basis]);
}

/** Эту заявку закончили, а о той же опасности говорят другие. */
export async function leaveFormer(db: Queryable, reportId: string, at: Date, basis: string): Promise<void> {
  await db.query(`update core.danger_reports set left_at = greatest(last_at, $2), left_basis = $3 where id = $1 and left_at is null`, [reportId, at.toISOString(), basis]);
}
