// Порты движка на настоящей базе организации.
import type { PoolClient } from 'pg';
import { housesInText } from '../../houses/index.ts';
import { workTypeForTopic } from '../../integration/index.ts';
import { getOrgSettings, intakeAt } from '../../settings/index.ts';
import { residentMeters, submitReading } from '../../readings/index.ts';
import { agreedTopic, matchTopic, menuTopics } from '../../reference/index.ts';
import { taskBriefs, taskFromMessenger } from '../../tasks/index.ts';
import { addLink, residentLinks } from '../repo/links.ts';
import { verifiedPhone } from '../repo/residents.ts';
import { dbAccountPorts } from './account-check.ts';
import { dbTalkPorts, photosWithRequest } from './requests.ts';
import { kindTitle, type ProblemKind } from './problem.ts';
import { clip } from './text.ts';
import { messengerTopic } from './topic-code.ts';
import type { Draft, Ports } from './types.ts';

export interface DialogRef {
  orgId: string;
  actorId: string;
  channel: string;
  chatId: string;
  dialogId: string;
  residentId: string;
}

const HAZARD_LINE = { yes: 'Житель: есть опасность или ущерб.', unknown: 'Опасность: житель не знает — уточнить.', no: null };

function description(d: Draft): string {
  const lines = [clip(d.problem ?? '', 1500)];
  if (d.common) lines.push('Место: подъезд, подвал или двор.');
  const hz = d.hazard ? HAZARD_LINE[d.hazard] : null;
  if (hz) lines.push(hz);
  if (d.aiHazard && d.hazard !== 'yes') lines.push('Помощник (ИИ): возможна опасность — уточнить.');
  if (d.kind && d.kindByAi) lines.push('Вид неисправности определил помощник (ИИ) — проверить.');
  lines.push('Подано жителем через мессенджер.');
  return lines.join('\n');
}

/** Вид работ: сначала уточнённая тема («pipe_leak.heating»); если её нет в словаре — сам вид неисправности. */
export async function workTypeOf(db: PoolClient, kind: ProblemKind, text: string): Promise<string | null> {
  const topic = messengerTopic(kind, text);
  return (await workTypeForTopic(db, 'messenger', topic)) ?? (topic !== kind ? workTypeForTopic(db, 'messenger', kind) : null);
}

async function submit(db: PoolClient, ref: DialogRef, d: Draft, seq: number) {
  const workTypeId = d.kind ? await workTypeOf(db, d.kind, d.problem ?? '') : null;
  const taskId = await taskFromMessenger(db, ref.orgId, ref.actorId, {
    sourceId: `${ref.channel}:${ref.dialogId}:${seq}`, receivedAt: new Date().toISOString(), workTypeId,
    fallbackTitle: kindTitle(d.kind), text: description(d),
    originalText: d.problem ?? undefined, hazard: d.hazard === 'yes' ? 'reported' : null,
    address: { houseId: d.house!.houseId, text: d.house!.text, premise: d.flat }, applicantPhone: d.phone,
  });
  const number = await addLink(db, ref.orgId, { taskId, channel: ref.channel, chatId: ref.chatId, residentId: ref.residentId });
  await photosWithRequest(db, ref, taskId, d.photos ?? []);
  return { number };
}

async function myRequests(db: PoolClient, residentId: string) {
  const links = await residentLinks(db, residentId, 5);
  const briefs = new Map((await taskBriefs(db, links.map((l) => l.taskId))).map((b) => [b.id, b]));
  return links.flatMap((l) => {
    const b = briefs.get(l.taskId);
    return b ? [{ number: l.number, title: b.title, status: b.status, addressText: b.addressText, withoutVisit: b.resolution !== null }] : [];
  });
}

export function dbPorts(db: PoolClient, ref: DialogRef): Ports {
  return {
    housesIn: async (text) => (await housesInText(db, text)).map((h) => ({ houseId: h.id, text: h.addressText, tokens: h.tokens })),
    reference: async (n) => {
      const a = await matchTopic(db, n);
      return a ? { code: a.code, answer: a } : null;
    },
    topic: (code) => agreedTopic(db, code),
    topics: () => menuTopics(db),
    submit: (d, seq) => submit(db, ref, d, seq),
    myRequests: () => myRequests(db, ref.residentId),
    readingMeters: async () => (await residentMeters(db, ref.residentId)).map((m) => ({
      id: m.id, label: [m.service, m.serialNumber ? `№${m.serialNumber}` : null, m.premise ? `кв. ${m.premise}` : null].filter(Boolean).join(', '),
    })),
    readingSubmit: (meterId, text) => submitReading(db, { orgId: ref.orgId, residentId: ref.residentId }, meterId, text),
    intake: async () => intakeAt((await getOrgSettings(db)).botHours, new Date()),
    ...dbTalkPorts(db, ref),
    ...dbAccountPorts(db, ref, () => verifiedPhone(db, ref.residentId)),
  };
}
