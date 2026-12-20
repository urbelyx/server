// Общее создание задачи для всех источников: ручная, из звонка внешней системы, позже из MAX.
import type { PoolClient } from 'pg';
import { badRequest, fromDbError } from '../../../http/errors.ts';
import { resolveHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { getDefaultService, getService, onDutyNow, type Service } from '../../services/index.ts';
import type { WorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { checkEmergency } from './emergency.ts';
import { decideDelivery, type Delivery } from './rules.ts';

/** Служба задачи: указанная, иначе служба вида работ, иначе служба по умолчанию. */
export async function resolveService(db: PoolClient, wt: WorkType | null, serviceId?: string | null): Promise<Service> {
  const id = serviceId ?? wt?.serviceId ?? null;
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
  /** «Только учёт»: без доставки исполнителю, подъёма и «возможной аварии». */
  quiet?: boolean;
}

async function delivery(db: PoolClient, p: Planned): Promise<Delivery> {
  const none = { assigneeId: null, needsAttention: false, attentionReason: null };
  if (p.finalStatus) return { status: p.finalStatus, ...none };
  if (p.attention) return { status: 'new', ...none, needsAttention: true, attentionReason: p.attention };
  return decideDelivery(p.service.deliveryMode, await onDutyNow(db, p.service.id));
}

export async function insertPlanned(db: PoolClient, orgId: string, actorId: string | null, planned: Planned): Promise<string> {
  // Дом не указан — пробуем определить по тексту адреса (для «возможной аварии» и карточки дома).
  const houseId = planned.address.houseId ?? (await resolveHouse(db, planned.address.text));
  const p = { ...planned, address: { ...planned.address, houseId } };
  const d = await delivery(db, p);
  const id = await repo
    .insertTask(db, orgId, {
      workTypeId: p.workTypeId, title: p.title, description: p.description, address: p.address,
      applicantPhone: p.applicantPhone, serviceId: p.service.id, source: p.source, ...d, dueAt: p.dueAt,
      externalDueAt: p.externalDueAt, externalState: p.externalState ?? null, receivedAt: p.receivedAt, createdAt: new Date().toISOString(), closed: Boolean(p.finalStatus),
      quiet: p.quiet ?? false,
    })
    .catch((e) => Promise.reject(fromDbError(e) ?? e));
  const details = {
    serviceId: p.service.id, delivery: p.service.deliveryMode, assigneeId: d.assigneeId, source: p.source.kind,
    status: d.status, attentionReason: d.attentionReason,
  };
  await record(db, { orgId, actorId, action: 'tasks.created', objectType: 'task', objectId: id, details });
  // Сигнал прибора — не обращение жителя: в «возможную аварию» по дому не входит.
  if (houseId && p.source.kind !== 'meter' && !p.quiet) await checkEmergency(db, orgId, actorId, { id, houseId, receivedAt: p.receivedAt });
  return id;
}
