// Общее создание задачи для всех источников: ручная, из звонка внешней системы, позже из MAX.
import type { PoolClient } from 'pg';
import { badRequest, conflict, fromDbError } from '../../../http/errors.ts';
import { canonicalHouseId, isAreaService, placeOfHouse, resolveHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { getDefaultService, getService, onDutyNow, type Service } from '../../services/index.ts';
import type { WorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { checkEmergency } from './emergency.ts';
import { decideDelivery, type Delivery } from './rules.ts';

export interface Place {
  service: Service;
  /** Дом другой организации или неясно чей — задача ждёт диспетчера с этой причиной. */
  attention?: string;
}

/**
 * Служба задачи: указанная → служба вида работ с галочкой «важнее участка» → дом спорный или чужой под запретом: диспетчер
 * → участок дома (как у звонков) → служба вида работ → служба по умолчанию.
 */
export async function placeFor(db: PoolClient, wt: WorkType | null, serviceId?: string | null, houseId?: string | null): Promise<Place> {
  const strong = serviceId ?? (wt?.overHouse ? wt.serviceId : null);
  if (strong || !houseId) return { service: await resolveService(db, strong ?? wt?.serviceId) };
  const house = await placeOfHouse(db, houseId, wt?.id ?? null);
  if (house.attention) return { service: await resolveService(db, null), attention: house.attention };
  return { service: await resolveService(db, house.serviceId ?? wt?.serviceId) };
}

/**
 * Человек сам выбрал участок для дома, который туда идти не должен (чужой при включённом запрете либо спорный).
 * Аварийную, Электрослужбу и другие службы без своих домов выбрать можно всегда.
 */
export async function refuseArea(db: PoolClient, service: Service, houseId: string | null | undefined, workTypeId: string | null): Promise<void> {
  if (!houseId || service.isDefault || !(await isAreaService(db, service.id))) return;
  const { attention } = await placeOfHouse(db, houseId, workTypeId);
  if (attention === 'foreign_house') throw conflict('Дом другой организации: дайте жителю её контакты или передайте обращение ей', attention);
  if (attention) throw conflict('Неясно, чей это дом. Сначала укажите это в карточке дома', attention);
}

/** Служба по номеру; не указана — служба по умолчанию. */
export async function resolveService(db: PoolClient, id: string | null | undefined): Promise<Service> {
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
  /** Создал помощник (ИИ) по домовому чату; сколько обращений за задачей стоит. */
  aiCreated?: boolean;
  reports?: number;
}

/** Доставка по настройке службы; с причиной «нужен человек» — без доставки, в очередь. */
export async function deliver(db: PoolClient, service: Service, attention?: string): Promise<Delivery> {
  if (attention) return { status: 'new', assigneeId: null, needsAttention: true, attentionReason: attention };
  return decideDelivery(service.deliveryMode, await onDutyNow(db, service.id));
}

async function delivery(db: PoolClient, p: Planned): Promise<Delivery> {
  const none = { assigneeId: null, needsAttention: false, attentionReason: null };
  if (p.finalStatus) return { status: p.finalStatus, ...none };
  return deliver(db, p.service, p.attention);
}

export async function insertPlanned(db: PoolClient, orgId: string, actorId: string | null, planned: Planned): Promise<string> {
  // Дом не указан — пробуем определить по тексту адреса (для «возможной аварии» и карточки дома).
  // Склеенный дом (миграция 0034) ведёт к главному: бот и старые ссылки могут помнить прежний номер.
  const given = planned.address.houseId;
  const houseId = given ? await canonicalHouseId(db, given) : await resolveHouse(db, planned.address.text);
  const p = { ...planned, address: { ...planned.address, houseId } };
  const d = await delivery(db, p);
  const id = await repo
    .insertTask(db, orgId, {
      workTypeId: p.workTypeId, title: p.title, description: p.description, address: p.address,
      applicantPhone: p.applicantPhone, serviceId: p.service.id, source: p.source, ...d, dueAt: p.dueAt,
      externalDueAt: p.externalDueAt, externalState: p.externalState ?? null, receivedAt: p.receivedAt, createdAt: new Date().toISOString(), closed: Boolean(p.finalStatus),
      aiCreated: p.aiCreated, reports: p.reports,
    })
    .catch((e) => Promise.reject(fromDbError(e) ?? e));
  const details = {
    serviceId: p.service.id, delivery: p.service.deliveryMode, assigneeId: d.assigneeId, source: p.source.kind,
    status: d.status, attentionReason: d.attentionReason, ...(p.aiCreated ? { aiCreated: true, reports: p.reports } : {}),
  };
  await record(db, { orgId, actorId, action: 'tasks.created', objectType: 'task', objectId: id, details });
  if (houseId) await checkEmergency(db, orgId, actorId, { id, houseId, receivedAt: p.receivedAt });
  return id;
}
