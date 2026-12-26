// Заявка жителя из мессенджера. Вид работ — по словарю тем (подключение messenger, код вида неисправности).
import type { PoolClient } from 'pg';
import type { HazardKind } from '../../hazard/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import type { WaitReason } from '../repo/waits.ts';
import { insertPlanned, notOurs, placeFor, placeUnknown } from './insert.ts';
import { noPlace } from './no-place.ts';
import { dueAt, type TaskStatus } from './rules.ts';

const DAY_MIN = 24 * 60;

export interface MessengerTaskInput {
  /** Ключ источника: `max:<диалог>:<номер>` — повтор не создаст вторую задачу. */
  sourceId: string;
  receivedAt: string;
  workTypeId: string | null;
  /** Название, если вид работ не определён. */
  fallbackTitle: string;
  text: string;
  address: repo.TaskAddress;
  applicantPhone: string | null;
  /** Создал помощник (ИИ) по домовому чату; сколько разных жителей за задачей (для «возможной аварии»). */
  aiCreated?: boolean;
  /** Слова жителя без строк, которые добавила программа. */
  originalText?: string;
  hazard?: HazardKind | null;
  /** Опасность увидел помощник (ИИ), а не правила. */
  hazardByAi?: boolean;
  reports?: number;
  outage?: repo.TaskOutage | null;
  /** Почему нужен человек, если тема распознана (outage_check, outage_overdue). */
  attention?: string;
}

/** Создать задачу. Вид работ не определён — задача в очереди службы по умолчанию с пометкой unknown_topic. */
export async function taskFromMessenger(db: PoolClient, orgId: string, actorId: string | null, m: MessengerTaskInput): Promise<string> {
  const wt = m.workTypeId ? await getWorkType(db, m.workTypeId) : null;
  // Тема не распознана — к диспетчеру (служба по умолчанию); распознана — участок дома, как у звонков.
  const { service, attention } = noPlace(m.address) ? await placeUnknown(db, wt) : await placeFor(db, wt, null, wt ? m.address.houseId : null);
  const received = new Date(m.receivedAt);
  return insertPlanned(db, orgId, actorId, {
    workTypeId: wt?.id ?? null, service, title: wt?.title ?? m.fallbackTitle, description: m.text, address: m.address,
    applicantPhone: m.applicantPhone, source: { kind: 'messenger', externalId: m.sourceId },
    dueAt: dueAt(received, wt?.dueMinutes ?? DAY_MIN), receivedAt: m.receivedAt, externalDueAt: null,
    aiCreated: m.aiCreated, reports: m.reports, originalText: m.originalText, hazard: m.hazard, hazardByAi: m.hazardByAi, outage: m.outage,
    // Чей это дом — важнее отключения: связь с ним видна отдельно, а заявка в любом случае у диспетчера.
    attention: notOurs(attention) ? attention : (m.attention ?? (wt ? attention : 'unknown_topic')),
  });
}

export interface TaskBrief {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  /** Закрыта без выезда: консультация или решено по телефону. */
  resolution: repo.ResolutionKind | null;
  addressText: string;
  /** Чьи контакты дали или кому передали. */
  partnerTitle: string | null;
  /** Почему отложена; без дня возврата — он внутренний. */
  waitReason: WaitReason | null;
  houseId: string | null;
  premise: string | null;
  phone: string | null;
}

/** Короткие сведения о задачах — для сообщений жителю о ходе работ. Без исполнителя и без отчёта. */
export async function taskBriefs(db: PoolClient, ids: string[]): Promise<TaskBrief[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<TaskBrief>(
    `select id, number::int as number, title, status, resolution_kind as resolution, address->>'text' as "addressText",
       (select p.title from core.partner_referrals h join core.partner_orgs p on p.id = h.partner_id where h.task_id = core.tasks.id) as "partnerTitle",
       (select w.reason from core.task_waits w where w.task_id = core.tasks.id and w.ended_at is null) as "waitReason",
       address->>'houseId' as "houseId", address->>'premise' as premise, applicant_phone as phone from core.tasks where id = any($1::uuid[])`,
    [ids],
  );
  return rows;
}
