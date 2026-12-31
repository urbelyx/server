// Общее создание задачи для всех источников: ручная, из звонка внешней системы, позже из MAX.
import type { PoolClient } from 'pg';
import { badRequest, conflict, fromDbError } from '../../../http/errors.ts';
import { markOf, passReports, reportDangers, touch, type Source } from '../../dangers/index.ts';
import { detectHazards, saidMentions, worseForHouse, type HazardKind, type Mention } from '../../hazard/index.ts';
import { canonicalHouseId, isAreaService, placeOfHouse, resolveHouse } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { getDefaultService, getService, type Service } from '../../services/index.ts';
import type { WorkType } from '../../worktypes/index.ts';
import { insertLink } from '../repo/links.ts';
import * as repo from '../repo/tasks.ts';
import { dangerOf, type Danger } from './danger.ts';
import { checkEmergency, joinPart, lockHousesForRecheck } from './emergency.ts';
import { deliveryOf } from './deliver.ts';
import { fits, keepWhole, shorten } from './long-text.ts';
import { restartDispatch } from './dispatch.ts';
import { noPlace } from './no-place.ts';
import type { Delivery } from './rules.ts';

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

/** Адреса ещё нет: заявка у диспетчера. Службу, которой дом не важен (газ, лифт), она уже знает, исполнителя — нет. */
export async function placeUnknown(db: PoolClient, wt: WorkType | null): Promise<Place & { attention: string }> {
  return { service: await resolveService(db, wt?.overHouse ? wt.serviceId : null), attention: wt ? 'no_area' : 'unknown_topic' };
}

/** Дом другой организации или неясно чей: решает только диспетчер, что бы ещё ни было известно. */
export const notOurs = (attention?: string) => attention === 'foreign_house' || attention === 'house_unclear';

/**
 * Человек сам выбрал участок для дома, который туда идти не должен (чужой при включённом запрете либо спорный).
 * Аварийную, Электрослужбу и другие службы без своих домов выбрать можно всегда.
 */
export async function refuseArea(db: PoolClient, service: Service, houseId: string | null | undefined, workTypeId: string | null): Promise<void> {
  if (!houseId || service.isDefault || !(await isAreaService(db, service.id))) return;
  const { attention } = await placeOfHouse(db, houseId, workTypeId);
  if (attention === 'foreign_house') throw conflict('Дом другой организации: дайте жителю её контакты или передайте обращение ей', attention);
  // Наш дом без участка: выбрать ЖЭУ — это и есть решение диспетчера.
  if (attention === 'house_unclear') throw conflict('Неясно, чей это дом. Сначала укажите это в карточке дома', attention);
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
  /** По адресу действует отключение: check — на проверку диспетчеру, linked — житель подтвердил, что нет во всём доме. */
  outage?: repo.TaskOutage | null;
  /** Создал помощник (ИИ) по домовому чату; сколько обращений за задачей стоит. */
  aiCreated?: boolean;
  reports?: number;
  /** Работа, которую организация выдала сама, а не обращение: в «возможную аварию» не считается. */
  ownWork?: boolean;
  /** Опасность, о которой сообщил сам житель; признаки в тексте ядро находит само. */
  hazard?: HazardKind | null;
  /** Её увидел помощник (ИИ): в истории видно, чья это догадка. */
  hazardByAi?: boolean;
  /** История внешней системы, загруженная при подключении: людей не зовёт, остаётся пометка. Опоздавшее из-за простоя сюда не относится. */
  history?: boolean;
  /** Опасность названа в отчёте исполнителя. */
  fromReport?: boolean;
  /** Опасности отменённой заявки, которые эта ведёт дальше: записи прежние, а из текста они могут быть и не видны. */
  carries?: { taskId: string; dangers: { id: string; kind: HazardKind }[] };
  /** Вторая неисправность того же обращения: новым обращением не считается, об опасности, которую уже ведёт авария subject, второй раз не зовёт. */
  partOf?: { taskId: string; subject: string; by: string };
  /** Слова диспетчера для тех, кто заявку ещё не принял. */
  offerNote?: string | null;
  /** Обращение, каким оно пришло; не указано — описание и заголовок. */
  originalText?: string | null;
  originalTopic?: string | null;
}

/**
 * Опасности, названные в обращении, с местом. Работа, которую организация выдала сама, обращением не считается.
 * «Запах газа устранили» в словах — не новая авария, как и в дополнении к заявке; тема «Запах газа» — всегда опасность.
 */
function mentionsOf(p: Planned): Mention[] {
  if (p.ownWork || p.finalStatus) return [];
  const text = saidMentions(p.originalText ?? p.description ?? '');
  const said = [...text, ...saidMentions(p.offerNote ?? '').filter((m) => !text.some((t) => t.kind === m.kind))];
  const topic = detectHazards(p.originalTopic ?? p.title).filter((k) => !said.some((m) => m.kind === k));
  const found: Mention[] = [...said, ...topic.map((kind) => ({ kind, place: null, also: false }))];
  if (!found.length && p.hazard) return [{ kind: p.hazard, place: null, also: false }];
  return found.filter((m) => !p.carries?.dangers.some((d) => d.kind === m.kind));
}

const SOURCE: Record<repo.Task['source']['kind'], Source> = { manual: 'staff', call: 'call', messenger: 'resident' };

/** Чьи это слова. Опасность увидел только помощник (ИИ) — так и записано. */
function sourceOf(p: Planned): Source {
  if (p.fromReport) return 'report';
  const byAi = p.aiCreated || (p.hazardByAi && !saidMentions(p.originalText ?? '').length);
  return byAi ? 'assistant' : SOURCE[p.source.kind];
}

/** Записи нет, а что было названо, в журнале остаётся: по нему понятно «снова пахнет». */
const past = (mentions: Mention[]) => {
  const danger = dangerOf(mentions.map((m) => ({ id: '', kind: m.kind, alert: false })));
  return danger ? { ...danger, dangerIds: [] } : {};
};

/** Записи об опасностях новой заявки: по ним её увидит сигнал. */
async function keepDangers(db: PoolClient, orgId: string, id: string, p: Planned, mentions: Mention[]): Promise<Danger | null> {
  const carried = p.carries?.dangers ?? [];
  if (p.carries) {
    const ids = carried.map((d) => d.id);
    await passReports(db, p.carries.taskId, id, ids);
    await touch(db, ids, 'alert');
  }
  const named = mentions.length && !p.history ? await reportDangers(db, { id, orgId }, { mentions, worse: false, source: sourceOf(p) }) : [];
  return dangerOf([...carried.map((d) => ({ ...d, alert: true })), ...named]);
}

async function delivery(db: PoolClient, p: Planned): Promise<Delivery> {
  const none = { assigneeId: null, needsAttention: false, attentionReason: null, dispatch: false };
  if (p.finalStatus) return { status: p.finalStatus, ...none };
  return deliveryOf(db, p.service, p.attention);
}

/** Дольше этого назад — уже не «сейчас». */
const NOW_MS = 12 * 3_600_000;
/**
 * Срок заявки идёт со времени, когда сообщил житель. Но об опасности людей зовут, только пока обращение свежее: слова о газе, которые
 * дошли или записаны через сутки, — новость этой минуты. Звонки внешней системы идут по своим правилам.
 */
const heardAt = (p: Planned, mentions: Mention[]) =>
  (mentions.length > 0 && p.source.kind !== 'call' && Date.now() - Date.parse(p.receivedAt) > NOW_MS ? new Date().toISOString() : p.receivedAt);

export async function insertPlanned(db: PoolClient, orgId: string, actorId: string | null, planned: Planned): Promise<string> {
  // Дом не указан — пробуем определить по тексту адреса (для «возможной аварии» и карточки дома).
  // Склеенный дом (миграция 0034) ведёт к главному: бот и старые ссылки могут помнить прежний номер.
  const given = planned.address.houseId;
  const byText = () => (noPlace(planned.address) ? null : resolveHouse(db, planned.address.text));
  const houseId = given ? await canonicalHouseId(db, given) : await byText();
  const p: Planned = { ...planned, address: { ...planned.address, houseId } };
  if (p.outage?.link === 'linked') p.finalStatus = 'closed';
  const d = await delivery(db, p);
  const mentions = mentionsOf(p);
  p.receivedAt = heardAt(p, mentions);
  const hazard = markOf([...mentions, ...(p.carries?.dangers ?? [])].map((m) => m.kind));
  // Признак опасности — аварийный порядок: заявка в очереди службы, людей зовёт сигнал, подбора нет.
  const dispatch = d.dispatch && !hazard;
  // Обращения об известном отключении сами по себе «возможную аварию» не создают. Дом занимается раньше, чем заявка получает
  // номер: счётчик один на организацию, и занявший его первым ждал бы дом у того, кто ждёт номер.
  const counted = houseId !== null && !p.ownWork && !p.outage;
  if (counted) await lockHousesForRecheck(db, [houseId]);
  const id = await repo
    .insertTask(db, orgId, {
      workTypeId: p.workTypeId, title: p.title, description: p.description && shorten(p.description), address: p.address,
      applicantPhone: p.applicantPhone, serviceId: p.service.id, source: p.source, ...d, dueAt: p.dueAt,
      externalDueAt: p.externalDueAt, externalState: p.externalState ?? null, receivedAt: p.receivedAt, createdAt: new Date().toISOString(), closed: Boolean(p.finalStatus),
      aiCreated: p.aiCreated, reports: p.reports, hazard, outage: p.outage, resolution: p.outage?.link === 'linked' ? 'outage' : null,
      originalText: p.originalText ?? p.description, originalTopic: p.originalTopic ?? p.title,
    })
    .catch((e) => Promise.reject(fromDbError(e) ?? e));
  if (p.offerNote) await repo.setOfferNote(db, id, p.offerNote);
  if (!fits(p.description)) await keepWhole(db, { orgId, id }, 'Полный текст', p.description!);
  if (p.partOf) await insertLink(db, orgId, id, p.partOf.taskId, p.partOf.by);
  const danger = await keepDangers(db, orgId, id, p, mentions);
  const details = {
    serviceId: p.service.id, delivery: p.service.deliveryMode, assigneeId: d.assigneeId, source: p.source.kind,
    status: d.status, attentionReason: d.attentionReason, ...(dispatch ? { dispatch } : {}), ...(danger ?? past(mentions)),
    ...(hazard && p.hazardByAi ? { dangerBy: 'assistant' } : {}), ...(p.outage ? { outageId: p.outage.id, outageLink: p.outage.link } : {}),
    ...(p.aiCreated ? { aiCreated: true, reports: p.reports } : {}),
  };
  await record(db, { orgId, actorId, action: 'tasks.created', objectType: 'task', objectId: id, details });
  if (dispatch) await restartDispatch(db, orgId, actorId, id, true);
  if (p.partOf) await joinPart(db, orgId, actorId, { id, houseId, worse: worseForHouse(p.description) }, p.partOf);
  else if (counted) await checkEmergency(db, orgId, actorId, { id, houseId, receivedAt: p.receivedAt, past: Boolean(p.history), worse: Boolean(p.carries) || worseForHouse(p.originalText ?? p.description) });
  return id;
}
