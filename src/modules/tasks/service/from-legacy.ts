// Перенос открытых заявок старой системы ИРКЦ (бот MAX, 28.10–18.11.2026) в задачи ядра.
// Тихо: задача «из прошлого» (quiet) — без доставки исполнителю, подъёма к начальству, «возможной аварии» и сообщений жителю
// (связи с жителем в channel.task_links нет). Тестовые заявки — сразу отменённые с причиной «тест».
// Переписка, отчёты и история старой системы — заметки задачи; фото — снимки задачи. Повторный перенос ничего не задваивает.
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import sharp from 'sharp';
import { placeOfHouse, resolveHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { getDefaultService } from '../../services/index.ts';
import { cleanPhoto } from './image.ts';
import { photoPath, saveFile } from './storage.ts';

export interface LegacyMessage { at: string; direction: 'staff' | 'resident'; kind: 'message' | 'clarification'; body: string }
export interface LegacyEvent { at: string; action: string }
export interface LegacyReport { at: string; result: string; state: string }
export interface LegacyPhoto { at: string; file: string }

export interface LegacyRequest {
  /** Номер заявки в старой системе. */
  number: string;
  createdAt: string;
  status: string;
  topic: string;
  description: string;
  address: string;
  phone: string | null;
  priority: string | null;
  test: boolean;
  messages: LegacyMessage[];
  events: LegacyEvent[];
  reports: LegacyReport[];
  photos: LegacyPhoto[];
}

export const LEGACY_SOURCE = 'irkc-legacy:';
const MAX_TEXT = 2000;

const STATUS_WORD: Record<string, string> = { new: 'новая', in_progress: 'в работе', awaiting_review: 'ждёт проверки отчёта', needs_clarification: 'нужно уточнение' };

const ACTION_WORD: Record<string, string> = {
  created: 'создана', updated: 'изменена', archived: 'убрана в архив', resident_reply_queued: 'ответ жителю',
  resident_message_received: 'сообщение жителя', resident_conversation_closed: 'переписка закрыта',
  delivery_attention_required: 'не доставлена исполнителю', photo_added: 'добавлено фото', completion_reported: 'отчёт о выполнении',
  closed_without_report: 'закрыта без отчёта', signal_confirmed: 'сигнал подтверждён', completion_accepted: 'отчёт принят',
  work_started: 'работа начата', work_progress_reported: 'ход работ', completion_returned: 'отчёт возвращён', resident_rated: 'оценка жителя',
};

const clip = (t: string, max = MAX_TEXT) => (t.length <= max ? t : `${t.slice(0, max - 1)}…`);

/** Дата и время по Сибаю (UTC+5): «21.11 10:05». */
export function sibayTime(iso: string): string {
  const d = new Date(Date.parse(iso) + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** Описание задачи: откуда она и в каком виде была, затем текст жителя. */
export function legacyDescription(r: LegacyRequest): string {
  const head = [`Перенесено из старой системы: заявка ${r.number}, там — «${STATUS_WORD[r.status] ?? r.status}»`];
  if (r.priority === 'high') head.push('высокий приоритет');
  return clip(`${head.join(', ')}.\nАдрес в заявке: ${r.address}\n${r.description}`);
}

/** Квартира из строки адреса старой заявки («…, кв. 7»). */
export function premiseOf(address: string): string | null {
  return address.match(/(?<![\p{L}])(?:кв|квартира)\.?\s*№?\s*(\d{1,4}[а-яА-Я]?)(?![\d\p{L}])/u)?.[1]?.toLowerCase() ?? null;
}

/** Заметки: переписка и отчёты по времени, в конце — история старой системы одной заметкой. */
export function legacyNotes(r: LegacyRequest): { at: string; text: string }[] {
  const said = r.messages.map((m) => ({
    at: m.at,
    text: clip(`${m.direction === 'resident' ? 'Житель' : m.kind === 'clarification' ? 'Сотрудник (уточнение)' : 'Сотрудник'}: ${m.body}`),
  }));
  const reports = r.reports.map((x) => ({ at: x.at, text: clip(`Отчёт исполнителя (${x.state === 'accepted' ? 'принят' : x.state === 'returned' ? 'возвращён' : 'на проверке'}): ${x.result}`) }));
  const notes = [...said, ...reports].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (r.events.length > 0) {
    const lines = r.events.map((e) => `${sibayTime(e.at)} — ${ACTION_WORD[e.action] ?? e.action}`);
    notes.push({ at: r.events.at(-1)!.at, text: clip(`История в старой системе:\n${lines.join('\n')}`) });
  }
  return notes;
}

async function houseText(db: PoolClient, id: string): Promise<string | null> {
  const { rows } = await db.query<{ text: string }>(`select address->>'text' as text from core.houses where id = $1`, [id]);
  return rows[0]?.text ?? null;
}

async function savePhoto(db: PoolClient, orgId: string, taskId: string, authorId: string, raw: Buffer, at: string): Promise<boolean> {
  // Старые снимки бывают WebP: приводим к JPEG, затем общая очистка (без EXIF и места съёмки).
  const jpeg = await sharp(raw).rotate().jpeg({ quality: 85 }).toBuffer().catch(() => null);
  const photo = jpeg ? cleanPhoto(jpeg, 'image/jpeg') : null;
  if (!photo) return false;
  const id = randomUUID();
  const sha256 = createHash('sha256').update(photo.bytes).digest('hex');
  const meta = await sharp(photo.bytes).metadata().catch(() => null);
  await saveFile(photoPath(orgId, taskId, id, photo.type), photo.bytes);
  await db.query(
    `insert into core.task_photos (id, org_id, task_id, author_id, content_type, size_bytes, sha256, width, height, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [id, orgId, taskId, authorId, photo.type, photo.bytes.length, sha256, meta?.width ?? null, meta?.height ?? null, at],
  );
  return true;
}

export interface LegacyResult { number: string; outcome: 'created' | 'exists'; taskNumber: number | null; status: string; notes: number; photos: number; photosSkipped: number }

/**
 * Перенести одну заявку. readPhoto(file) — байты файла старого снимка или null.
 * authorId — сотрудник, от имени которого записываются снимки (в старой базе исполнители другие).
 */
export async function importLegacy(
  db: PoolClient, orgId: string, authorId: string, r: LegacyRequest, readPhoto: (file: string) => Promise<Buffer | null>,
): Promise<LegacyResult> {
  const source = `${LEGACY_SOURCE}${r.number}`;
  const existing = await db.query<{ number: number; status: string }>(
    `select number, status from core.tasks where org_id = $1 and source_kind = 'messenger' and source_external_id = $2`, [orgId, source],
  );
  if (existing.rows[0]) {
    return { number: r.number, outcome: 'exists', taskNumber: existing.rows[0].number, status: existing.rows[0].status, notes: 0, photos: 0, photosSkipped: 0 };
  }
  const houseId = await resolveHouse(db, r.address);
  const serviceId = (houseId ? (await placeOfHouse(db, houseId, null)).serviceId : null) ?? (await getDefaultService(db))?.id;
  if (!serviceId) throw new Error('Нет службы по умолчанию');
  const address = { houseId, text: (houseId ? await houseText(db, houseId) : null) ?? r.address, premise: premiseOf(r.address) };
  const status = r.test ? 'cancelled' : 'new';
  const due = new Date(Date.parse(r.createdAt) + 24 * 3600_000).toISOString();
  const { rows } = await db.query<{ id: string; number: number }>(
    `insert into core.tasks (org_id, title, description, address, applicant_phone, service_id, status, source_kind, source_external_id,
       due_at, received_at, created_at, quiet, cancel_reason, closed_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'messenger', $8, $9, $10, $10, true, $11, case when $7 = 'cancelled' then now() end)
     returning id, number`,
    [orgId, clip(r.topic || 'Обращение жителя', 500), legacyDescription(r), address, r.phone, serviceId, status, source, due, r.createdAt, r.test ? 'тест' : null],
  );
  const task = rows[0]!;
  await record(db, {
    orgId, actorId: null, action: 'tasks.created', objectType: 'task', objectId: task.id,
    details: { serviceId, source: 'messenger', status, legacy: r.number, by: 'перенос из старой системы' },
  });
  const notes = legacyNotes(r);
  for (const n of notes) {
    await db.query(`insert into core.task_notes (org_id, task_id, author_id, kind, text, created_at) values ($1, $2, null, 'progress', $3, $4)`, [orgId, task.id, n.text, n.at]);
  }
  let photos = 0;
  for (const p of r.photos) {
    const raw = await readPhoto(p.file);
    if (raw && (await savePhoto(db, orgId, task.id, authorId, raw, p.at))) photos++;
  }
  return { number: r.number, outcome: 'created', taskNumber: task.number, status, notes: notes.length, photos, photosSkipped: r.photos.length - photos };
}
