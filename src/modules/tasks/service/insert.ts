// Общее создание задачи для всех источников: ручная, из звонка внешней системы, позже из MAX.
import type { PoolClient } from 'pg';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { detectHazard, normalize, type HazardKind } from '../../hazard/index.ts';
import { canonicalHouseId, resolveHouse, serviceOfHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { getDefaultService, getService, onDutyNow, type Service } from '../../services/index.ts';
import type { WorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { checkEmergency } from './emergency.ts';
import { decideDelivery, type Delivery } from './rules.ts';

/**
 * Служба задачи: указанная → служба вида работ с галочкой «важнее участка» → участок дома (как у звонков)
 * → служба вида работ → служба по умолчанию.
 */
export async function resolveService(db: PoolClient, wt: WorkType | null, serviceId?: string | null, houseId?: string | null): Promise<Service> {
  const strong = wt?.overHouse ? wt.serviceId : null;
  const house = !serviceId && !strong && houseId ? await serviceOfHouse(db, houseId) : null;
  const id = serviceId ?? strong ?? house ?? wt?.serviceId ?? null;
  const service = id ? await getService(db, id) : await getDefaultService(db);
  if (!service) throw badRequest(id ? 'Служба не найдена' : 'Не указана служба и нет службы по умолчанию');
  return service;
}

export interface Planned {
  workTypeId: string | null;
  service: Service;
  title: string;
  description: string | null;
  address: repo.TaskAddress;
  applicantPhone: string | null;
  source: repo.Task['source'];
  dueAt: string;
  /** Когда поступило обращение. */
  receivedAt: string;
  externalDueAt: string | null;
  externalState?: string | null;
  /** Задача рождается закрытой или отменённой (внешняя запись уже завершена). */
  finalStatus?: 'closed' | 'cancelled';
  /** Причина, по которой нужен человек, без доставки исполнителю (например, unknown_topic). */
  attention?: string;
  /** По адресу действует отключение: check — на проверку диспетчеру, linked — житель подтвердил, что нет во всём доме. */
  outage?: repo.TaskOutage | null;
  /** Создал помощник (ИИ) по домовому чату; сколько обращений за задачей стоит. */
  aiCreated?: boolean;
  reports?: number;
  /** Работа, которую организация выдала сама, а не обращение: в «возможную аварию» не считается. */
  ownWork?: boolean;
  /** Опасность, о которой сообщил сам житель; признаки в тексте ядро находит само. */
  hazard?: HazardKind | null;
  /** Обращение, каким оно пришло; не указано — описание и заголовок. */
  originalText?: string | null;
  originalTopic?: string | null;
}

/** Признак опасности в тексте обращения. Работа, которую организация выдала сама, обращением не считается. */
function hazardOf(p: Planned): HazardKind | null {
  if (p.ownWork || p.finalStatus) return null;
  return detectHazard(normalize(p.originalText ?? p.description)) ?? detectHazard(normalize(p.originalTopic ?? p.title)) ?? p.hazard ?? null;
}

async function delivery(db: PoolClient, p: Planned): Promise<Delivery> {
  const none = { assigneeId: null, needsAttention: false, attentionReason: null };
  if (p.finalStatus) return { status: p.finalStatus, ...none };
  if (p.attention) return { status: 'new', ...none, needsAttention: true, attentionReason: p.attention };
  return decideDelivery(p.service.deliveryMode, await onDutyNow(db, p.service.id));
}

export async function insertPlanned(db: PoolClient, orgId: string, actorId: string | null, planned: Planned): Promise<string> {
  // Дом не указан — пробуем определить по тексту адреса (для «возможной аварии» и карточки дома).
  // Склеенный дом (миграция 0034) ведёт к главному: бот и старые ссылки могут помнить прежний номер.
  const given = planned.address.houseId;
  const houseId = given ? await canonicalHouseId(db, given) : await resolveHouse(db, planned.address.text);
  const p: Planned = { ...planned, address: { ...planned.address, houseId } };
  if (p.outage?.link === 'linked') p.finalStatus = 'closed';
  const d = await delivery(db, p);
  const hazard = hazardOf(p);
  const id = await repo
    .insertTask(db, orgId, {
      workTypeId: p.workTypeId, title: p.title, description: p.description, address: p.address,
      applicantPhone: p.applicantPhone, serviceId: p.service.id, source: p.source, ...d, dueAt: p.dueAt,
      externalDueAt: p.externalDueAt, externalState: p.externalState ?? null, receivedAt: p.receivedAt, createdAt: new Date().toISOString(), closed: Boolean(p.finalStatus),
      aiCreated: p.aiCreated, reports: p.reports, hazard, outage: p.outage, resolution: p.outage?.link === 'linked' ? 'outage' : null,
      originalText: p.originalText ?? p.description, originalTopic: p.originalTopic ?? p.title,
    })
    .catch((e) => Promise.reject(fromDbError(e) ?? e));
  const details = {
    serviceId: p.service.id, delivery: p.service.deliveryMode, assigneeId: d.assigneeId, source: p.source.kind,
    status: d.status, attentionReason: d.attentionReason, ...(hazard ? { hazard } : {}), ...(p.outage ? { outageId: p.outage.id, outageLink: p.outage.link } : {}), ...(p.aiCreated ? { aiCreated: true, reports: p.reports } : {}),
  };
  await record(db, { orgId, actorId, action: 'tasks.created', objectType: 'task', objectId: id, details });
  // Обращения об известном отключении сами по себе «возможную аварию» не создают.
  if (houseId && !p.ownWork && !p.outage) await checkEmergency(db, orgId, actorId, { id, houseId, receivedAt: p.receivedAt });
  return id;
}
