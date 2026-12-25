import type { Queryable } from '../../../db/pool.ts';
import type { DialogState } from '../service/types.ts';

export interface DialogRow {
  id: string;
  channel: string;
  chatId: string;
  residentId: string;
  state: DialogState | Record<string, never>;
  pending: string[];
  /** Фото, которые ждут разбора вместе с текстом. */
  pendingPhotos: string[];
}

export const DIALOG = `id, channel, chat_id as "chatId", resident_id as "residentId", state, pending, pending_photos as "pendingPhotos"`;

/** Полчаса после слов об опасности (state.danger) разговор d с этим жителем идёт раньше остальных: и разбор его слов, и ответы ему. */
export const IN_DANGER = `coalesce(d.state->>'danger' > to_char(clock_timestamp() at time zone 'UTC' - interval '30 minutes', 'YYYY-MM-DD"T"HH24:MI:SS'), false)`;

/** Событие уже было? Записывает новое и отвечает false; повтор — true. */
export async function seenEvent(db: Queryable, orgId: string, channel: string, eventId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `insert into channel.events (org_id, channel, event_id) values ($1, $2, $3) on conflict do nothing`,
    [orgId, channel, eventId],
  );
  return rowCount === 0;
}

/** Диалог под блокировкой (создаётся при первом событии). */
export async function lockDialog(db: Queryable, orgId: string, channel: string, chatId: string, residentId: string): Promise<DialogRow> {
  await db.query(
    `insert into channel.dialogs (org_id, channel, chat_id, resident_id) values ($1, $2, $3, $4) on conflict (org_id, channel, chat_id) do nothing`,
    [orgId, channel, chatId, residentId],
  );
  const { rows } = await db.query<DialogRow>(`select ${DIALOG} from channel.dialogs where channel = $1 and chat_id = $2 for update`, [channel, chatId]);
  return rows[0]!;
}

/** Добавить текст и фото к ожидающим разбора и отложить разбор на pauseMs (житель может дописывать). */
export async function addPending(db: Queryable, id: string, text: string | null, photos: string[], pauseMs: number): Promise<void> {
  await db.query(
    `update channel.dialogs set pending = case when $2::text is null then pending else array_append(pending, $2) end,
       pending_photos = pending_photos || $4::uuid[], process_after = clock_timestamp() + make_interval(secs => $3::float / 1000),
       updated_at = now() where id = $1`,
    [id, text, pauseMs, photos],
  );
}

/**
 * Диалог, где пауза прошла раньше других, причём не меньше lateMs назад; об опасности — первым; занятые другим запросом пропускаются.
 */
export async function dueDialog(db: Queryable, lateMs: number): Promise<DialogRow | null> {
  const { rows } = await db.query<DialogRow>(
    `select ${DIALOG} from channel.dialogs d where process_after <= clock_timestamp() - make_interval(secs => $1::float / 1000)
     order by ${IN_DANGER} desc, process_after limit 1 for update skip locked`, [lateMs]);
  return rows[0] ?? null;
}

/** Разобрать не вышло: вернуться к диалогу позже. Сообщения жителя остаются ждать разбора. */
export async function postponeDialog(db: Queryable, id: string, ms: number): Promise<void> {
  await db.query(
    `update channel.dialogs set process_after = clock_timestamp() + make_interval(secs => $2::float / 1000) where id = $1 and process_after is not null`,
    [id, ms]);
}

export async function saveDialog(db: Queryable, id: string, state: DialogState, clearPending: boolean): Promise<void> {
  await db.query(
    `update channel.dialogs set state = $2, pending = case when $3 then '{}' else pending end,
       pending_photos = case when $3 then '{}' else pending_photos end,
       process_after = case when $3 then null else process_after end, updated_at = now() where id = $1`,
    [id, state, clearPending],
  );
}

/**
 * Сотрудник написал жителю по заявке: следующие слова жителя — ответ по ней. Строка диалога блокируется,
 * чтобы не затереть разбор, который идёт в это же время.
 */
export async function expectAnswer(db: Queryable, channel: string, chatId: string, ask: { number: number; until: string }): Promise<void> {
  await db.query(
    `update channel.dialogs set state = state || jsonb_build_object('ask', $3::jsonb), updated_at = now() where channel = $1 and chat_id = $2`,
    [channel, chatId, JSON.stringify(ask)],
  );
}
