// Порты движка на настоящей базе организации.
import type { PoolClient } from 'pg';
import { flatText } from '../../hazard/index.ts';
import { contactsForHouse, foreignHousesInText, housesInText } from '../../houses/index.ts';
import { workTypeForTopic } from '../../integration/index.ts';
import { getOrgSettings, intakeAt } from '../../settings/index.ts';
import { residentMeters, submitReading } from '../../readings/index.ts';
import { agreedTopic, matchTopic, menuTopics } from '../../reference/index.ts';
import { lateLine, matchOutage, PROGRAM_LINES, verify, type OutageMatch, type Resource } from '../../outages/index.ts';
import { giveContacts, NO_PLACE, placeLines, residentWaitWords, taskBriefs, taskFromMessenger, type TaskOutage } from '../../tasks/index.ts';
import { knownPlaces } from '../repo/known-places.ts';
import { addLink, markNotified, residentLinks } from '../repo/links.ts';
import { externalIdOf, verifiedPhone } from '../repo/residents.ts';
import { dbAccountPorts } from './account-check.ts';
import { clarify, COMMON_LINE } from './clarify.ts';
import { dbTalkPorts, photosWithRequest } from './requests.ts';
import { dangerNow } from './hazard.ts';
import { isCalm } from './hours.ts';
import { plainFault } from './outage-talk.ts';
import { kindTitle, type ProblemKind } from './problem.ts';
import { clip } from './text.ts';
import { messengerTopic } from './topic-code.ts';
import { askPerson } from './unparsed.ts';
import type { Draft, FoundHouse, OutageAnswer, OutageInfo, Ports } from './types.ts';

export interface DialogRef {
  orgId: string;
  actorId: string;
  channel: string;
  chatId: string;
  dialogId: string;
  residentId: string;
  /** Когда житель это написал, если слова дошли с задержкой. */
  writtenAt?: string;
}

const HAZARD_LINE = { yes: 'Житель: есть опасность или ущерб.', unknown: 'Опасность: житель не знает — уточнить.', no: null };

/** Отключение по адресу есть, но жалоба под него не подходит — чтобы диспетчер и мастер это видели. */
const OUTAGE_LINE: Partial<Record<OutageAnswer, string>> = {
  own: 'По дому действует отключение, но житель пишет, что так только у него.',
  part: 'По дому действует отключение, но житель пишет, что так только в подъезде или по стояку.',
};

/** known — адреса жителя из прежних заявок и счетов: нужны, только пока он не назвал адрес опасности. late — строка о задержке. */
function description(d: Draft, known: string[], late: string | null): string {
  const lines = d.problem ? [clip(d.problem, 1500)] : [];
  if (!d.house) lines.push(...placeLines(known, d.options.map((h) => h.text)));
  if (d.common) lines.push(COMMON_LINE);
  const hz = d.aiHazard ? PROGRAM_LINES.hazardByAi : d.hazard ? HAZARD_LINE[d.hazard] : null;
  if (hz) lines.push(hz);
  if (d.outage?.answer && d.outage.answer in OUTAGE_LINE) lines.push(OUTAGE_LINE[d.outage.answer]!);
  if (d.kind && d.kindByAi) lines.push(PROGRAM_LINES.kindByAi);
  if (late) lines.push(late);
  lines.push(PROGRAM_LINES.source);
  return lines.join('\n');
}

/** Вид работ: сначала уточнённая тема («pipe_leak.heating»); если её нет в словаре — сам вид неисправности. */
export async function workTypeOf(db: PoolClient, kind: ProblemKind, text: string): Promise<string | null> {
  const topic = messengerTopic(kind, text);
  return (await workTypeForTopic(db, 'messenger', topic)) ?? (topic !== kind ? workTypeForTopic(db, 'messenger', kind) : null);
}

const RESOURCE: Partial<Record<ProblemKind, Resource>> = {
  no_water: 'cold_water', no_hot_water: 'hot_water', no_heating: 'heating', weak_heating: 'heating', no_electricity: 'electricity',
};

async function activeOutage(db: PoolClient, kind: ProblemKind | null, houseId: string) {
  const resource = kind ? RESOURCE[kind] : undefined;
  return resource ? matchOutage(db, { resource, houseId, at: new Date().toISOString() }) : null;
}

async function outageInfo(db: PoolClient, kind: ProblemKind, houseId: string): Promise<OutageInfo | null> {
  const m = await activeOutage(db, kind, houseId);
  if (!m) return null;
  const { outage: o } = m;
  return { id: o.id, resource: o.resource, planned: o.kind === 'planned', reason: o.reason, until: o.plannedEndAt, overdue: m.overdue, part: m.fit === 'part' };
}

/** Слова жителя против отключения — тем же правилом, что у диспетчера. */
const refusalOf = (db: PoolClient, d: Draft, m: OutageMatch) => verify(db, m.outage, {
  houseId: d.house!.houseId, at: new Date().toISOString(), hazard: plainFault(d), topics: [kindTitle(d.kind)], text: d.problem, place: d.house!.text,
  // Фото смотрит человек.
  added: d.photos?.length ? { unclear: true } : undefined });

/**
 * Как заявка соотносится с отключением. Проверяется заново в той же транзакции, что и сохранение: отключение могли завершить,
 * а могли и подтвердить, пока житель отвечал, — тогда решает диспетчер.
 */
async function linkFor(db: PoolClient, d: Draft): Promise<{ outage: TaskOutage; attention: string } | null> {
  const answer = d.outage?.answer;
  if (answer === 'own' || answer === 'part' || plainFault(d)) return null;
  const m = await activeOutage(db, d.kind, d.house!.houseId);
  if (!m) return null;
  const refusal = await refusalOf(db, d, m);
  return !refusal || refusal.code === 'reason_needed' ? { outage: { id: m.outage.id, link: 'check' }, attention: m.overdue ? 'outage_overdue' : 'outage_check' } : null;
}

type Link = { outage: TaskOutage; attention?: string } | null;

async function save(db: PoolClient, ref: DialogRef, d: Draft, seq: number, link: Link) {
  const workTypeId = d.kind ? await workTypeOf(db, d.kind, d.problem ?? '') : null;
  // Без адреса уходит только опасность (alarm.ts): где она, скажет житель или выяснит диспетчер.
  const settings = await getOrgSettings(db);
  const known = d.house ? [] : await knownPlaces(db, ref.residentId, settings.residentAccounts);
  const late = ref.writtenAt ? lateLine(new Date(ref.writtenAt), settings.botHours.timezone) : null;
  const taskId = await taskFromMessenger(db, ref.orgId, ref.actorId, {
    sourceId: `${ref.channel}:${ref.dialogId}:${seq}`, receivedAt: ref.writtenAt ?? new Date().toISOString(), workTypeId,
    fallbackTitle: kindTitle(d.kind), text: description(d, known, late),
    originalText: d.problem ?? undefined, hazard: d.hazard === 'yes' ? (dangerNow(d.problem ?? '') ?? 'reported') : null, hazardByAi: d.aiHazard,
    address: { houseId: d.house?.houseId ?? null, text: d.house?.text ?? NO_PLACE, premise: d.flat }, applicantPhone: d.phone, ...link,
  });
  const number = await addLink(db, ref.orgId, { taskId, channel: ref.channel, chatId: ref.chatId, residentId: ref.residentId });
  // О связи с отключением бот говорит сразу — отдельного сообщения «закрыта» не нужно.
  if (link?.outage.link === 'linked') await markNotified(db, taskId, 'outage');
  await photosWithRequest(db, ref, taskId, d.photos ?? []);
  // Чужой дом без признаков опасности: контакты сразу. Иначе заявка остаётся у диспетчера.
  const contacts = isCalm(d) ? await giveContacts(db, ref.orgId, ref.actorId, taskId) : null;
  if (contacts) await markNotified(db, taskId, 'closed');
  return { number, contacts };
}

const submit = async (db: PoolClient, ref: DialogRef, d: Draft, seq: number) => save(db, ref, d, seq, await linkFor(db, d));

/** Сразу связать и закрыть — только если совпало всё; иначе обычная заявка, и решит диспетчер. */
async function report(db: PoolClient, ref: DialogRef, d: Draft, seq: number) {
  const m = await activeOutage(db, d.kind, d.house!.houseId);
  if (!m || m.overdue || m.fit === 'part' || (await refusalOf(db, d, m))) return null;
  return save(db, ref, d, seq, { outage: { id: m.outage.id, link: 'linked' } });
}

async function myRequests(db: PoolClient, residentId: string) {
  const links = await residentLinks(db, residentId, 5);
  const briefs = new Map((await taskBriefs(db, links.map((l) => l.taskId))).map((b) => [b.id, b]));
  return links.flatMap((l) => {
    const b = briefs.get(l.taskId);
    return b ? [{ number: l.number, title: b.title, status: b.status, addressText: b.addressText, withoutVisit: b.resolution !== null, outage: b.resolution === 'outage', partnerTitle: b.partnerTitle, waiting: residentWaitWords(b.waitReason) }] : [];
  });
}

/** Дома из текста жителя: свои; если своих нет — чужие, с контактами обслуживающей организации, когда они проверены. */
async function housesIn(db: PoolClient, text: string): Promise<FoundHouse[]> {
  const own = await housesInText(db, text);
  if (own.length > 0) return own.map((h) => ({ houseId: h.id, text: h.addressText, tokens: h.tokens }));
  const out: FoundHouse[] = [];
  for (const h of await foreignHousesInText(db, text)) {
    const p = await contactsForHouse(db, h.id, null);
    out.push({ houseId: h.id, text: h.addressText, tokens: h.tokens, ...(p ? { partner: { title: p.title, phone: p.phone, hours: p.hours } } : {}) });
  }
  return out;
}

export function dbPorts(db: PoolClient, ref: DialogRef): Ports {
  return {
    housesIn: (text) => housesIn(db, text),
    reference: async (n) => {
      const a = await matchTopic(db, n);
      return a ? { code: a.code, answer: a } : null;
    },
    topic: (code) => agreedTopic(db, code),
    topics: () => menuTopics(db),
    submit: (d, seq) => submit(db, ref, d, seq),
    clarify: (number, c) => clarify(db, ref, number, c),
    outage: (kind, houseId) => outageInfo(db, kind, houseId),
    report: (d, seq) => report(db, ref, d, seq),
    pass: async (story) => askPerson(db, ref.orgId, { channel: ref.channel, chatId: ref.chatId, externalId: await externalIdOf(db, ref.residentId), writtenAt: ref.writtenAt }, story),
    myRequests: () => myRequests(db, ref.residentId),
    readingMeters: async () => (await residentMeters(db, ref.residentId)).map((m) => ({
      id: m.id, label: [m.service, m.serialNumber ? `№${m.serialNumber}` : null, flatText(m.premise)].filter(Boolean).join(', '),
    })),
    readingSubmit: (meterId, text) => submitReading(db, { orgId: ref.orgId, residentId: ref.residentId }, meterId, text),
    intake: async () => intakeAt((await getOrgSettings(db)).botHours, new Date()),
    ...dbTalkPorts(db, ref),
    ...dbAccountPorts(db, ref, () => verifiedPhone(db, ref.residentId)),
  };
}
