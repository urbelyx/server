// Сообщения жителей, которые ядро разобрать не смогло: их видит и закрывает человек. Об опасном сигнал идёт после первой же неудачи.
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { conflict, forbidden, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { agreedTopic } from '../../reference/index.ts';
import { hasPermission, scopeOf, type Principal } from '../../rights/index.ts';
import { getDefaultService } from '../../services/index.ts';
import { closeSignals, openSignal } from '../../signals/index.ts';
import { dangerSaid, setResidentWaiting, taskForAction } from '../../tasks/index.ts';
import { expectClarify } from '../repo/dialogs.ts';
import { storeAsked } from '../repo/incoming.ts';
import { addLink, linkOf } from '../repo/links.ts';
import { insertMessage } from '../repo/messages.ts';
import { enqueue } from '../repo/outbox.ts';
import { attachPhotos } from '../repo/photos.ts';
import { upsertResident } from '../repo/residents.ts';
import * as repo from '../repo/unparsed.ts';
import { detectHazard } from './hazard.ts';
import { submitted, T } from './replies.ts';
import { ASK_MS } from './talk.ts';
import type { Story } from './types.ts';
import { closeAnswer, type CloseInput } from './unparsed-answer.ts';

type Chat = { channel: string; chatId: string };

/** Столько сигналов об обычных сообщениях открыто разом: при сбое настройки их были бы сотни. Остальные видны в списке. */
const SIGNALS_AT_ONCE = 10;

/** Сигналы о том, что пора прочитать человеку. Службы по умолчанию нет — некому: сообщения видны в списке. */
export async function announce(db: PoolClient, orgId: string): Promise<void> {
  const ids = await repo.unannounced(db, SIGNALS_AT_ONCE);
  const service = ids.length ? await getDefaultService(db) : null;
  if (!service) return;
  for (const subjectId of ids) await openSignal(db, { orgId, kind: 'unparsed', taskId: null, subjectId, serviceId: service.id });
}

/** Разобрались сами: сигнал больше не нужен. */
export async function wordsParsed(db: PoolClient, ids: string[]): Promise<void> {
  for (const subjectId of ids) await closeSignals(db, { kind: 'unparsed', subjectId, reason: 'parsed' });
}

/** Бот больше не держит слова разговора: они разобраны. */
export const wordsReleased = async (db: PoolClient, c: Chat): Promise<void> => wordsParsed(db, await repo.releaseWords(db, c));

/** Программа не справилась, слова читает человек — житель об этом знает и не ждёт ответа бота. */
export const tellGiven = (db: PoolClient, orgId: string, c: Chat): Promise<void> => enqueue(db, orgId, c.channel, c.chatId, [T.givenToPeople]);

/** Житель попросил диспетчера прочитать самому: рассказ сразу в «Прочитайте сами». writtenAt — если его слова дошли с задержкой. */
export async function askPerson(db: PoolClient, orgId: string, c: Chat & { externalId: string; writtenAt?: string }, story: Story): Promise<void> {
  const payload = {
    kind: 'message', chat: { id: c.chatId, kind: 'dialog' }, sender: { id: c.externalId }, text: story.text || null,
    contact: story.phone ? { phone: story.phone } : null, attachments: story.photos.map((fileId) => ({ kind: 'image', fileId })),
  };
  await storeAsked(db, orgId, {
    channel: c.channel, chatId: c.chatId, eventId: `asked:${randomUUID()}`, payload, sentAt: c.writtenAt ?? new Date().toISOString(), urgent: detectHazard(story.text) !== null,
  });
  await announce(db, orgId);
}

/** Чья это служба, по неразобранному не узнать: список видит только тот, кто отвечает за всю организацию. false — список пуст. */
function sees(me: Principal): boolean {
  if (hasPermission(me.roles, 'settings.manage') || scopeOf(me, 'tasks.assign') === 'org') return true;
  if (scopeOf(me, 'tasks.assign') === 'service') return false;
  throw forbidden();
}

const ABOUT: Record<string, string> = { button: 'button', started: 'started' };
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Что прислал житель. Форма могла быть незнакомой, поэтому ничему здесь не верим на слово. */
function contentOf(p: Record<string, unknown>) {
  const files = Array.isArray(p.attachments) ? (p.attachments as Record<string, unknown>[]) : [];
  const contact = (p.contact ?? null) as { phone?: unknown } | null;
  const started = p.kind === 'started' || /^\/start(?:\s|$)/.test(str(p.text) ?? '');
  const text = str(p.text);
  const about = started ? 'started' : (ABOUT[String(p.kind)] ?? (contact?.phone ? 'contact' : text ? 'message' : files.length ? 'attachment' : 'unknown'));
  return {
    // За /start бывает код входа сотрудника.
    text: started ? null : (text?.slice(0, 4000) ?? null), about,
    phone: str(contact?.phone)?.slice(0, 32) ?? null,
    photos: files.flatMap((f) => (typeof f?.fileId === 'string' && UUID.test(f.fileId) ? [f.fileId] : [])),
  };
}

type Content = ReturnType<typeof contentOf>;
/** Ждёт ли житель ответа: он что-то рассказал, и писать ему есть куда. */
const waitsAnswer = (r: repo.UnparsedRow, c: Content) => r.chatId !== null && r.residentId !== null && (c.text !== null || c.photos.length > 0);

function view(r: repo.UnparsedRow) {
  const c = contentOf(r.payload);
  const sender = (r.payload.sender ?? null) as { name?: unknown } | null;
  return {
    id: r.id, receivedAt: r.receivedAt.toISOString(), sentAt: r.sentAt?.toISOString() ?? null, text: c.text, about: c.about, photos: c.photos.length,
    danger: r.urgent, attempts: r.attempts, reason: r.reason, residentName: r.residentName ?? str(sender?.name)?.slice(0, 200) ?? null, phone: r.phone ?? c.phone, waitsAnswer: waitsAnswer(r, c),
  };
}

export async function unparsedMessages(db: PoolClient, me: Principal, limit: number) {
  if (!sees(me)) return { items: [], waiting: { count: 0, oldestAt: null } };
  return { items: (await repo.listUnparsed(db, limit)).map(view), waiting: await repo.waiting(db) };
}

/** Слова и снимки — в переписку заявки; житель узнаёт её номер, и дальше новости о ней приходят ему сами. */
async function handOver(db: PoolClient, me: Principal, m: repo.UnparsedRow, taskId: string): Promise<void> {
  const task = await taskForAction(db, me, taskId, 'tasks.assign');
  const sender = (m.payload.sender ?? {}) as { id?: unknown; name?: unknown };
  const residentId = m.residentId ?? (str(sender.id) ? (await upsertResident(db, me.orgId, m.channel, String(sender.id).slice(0, 64), str(sender.name)?.slice(0, 200) ?? null)).id : null);
  if (!m.chatId || !residentId) return;
  const link = await linkOf(db, task.id);
  if (link && (link.channel !== m.channel || link.chatId !== m.chatId)) throw conflict('Эта заявка уже связана с обращением другого жителя', 'already_linked');
  const { text, photos } = contentOf(m.payload);
  const number = link?.number ?? (await addLink(db, me.orgId, { taskId: task.id, channel: m.channel, chatId: m.chatId, residentId }));
  if (text || photos.length) {
    const messageId = await insertMessage(db, { orgId: me.orgId, taskId: task.id, side: 'resident', text: text?.slice(0, 2000) ?? null });
    const attached = await attachPhotos(db, messageId, photos);
    const danger = await dangerSaid(db, task.id, text);
    await record(db, {
      orgId: me.orgId, actorId: me.userId, action: 'tasks.resident_message', objectType: 'task', objectId: task.id,
      details: { kind: 'message', length: text?.length ?? 0, photos: attached, ...(danger ?? {}) },
    });
  }
  // Дописанное к прежней заявке читает тот, кто её ведёт. Новую завели по этим самым словам.
  if (link) await setResidentWaiting(db, task.id, true);
  await enqueue(db, me.orgId, m.channel, m.chatId, [submitted(number)], task.id);
}

/** Разговор занимаем первым, как и разбор после паузы. */
async function locked(db: PoolClient, id: string): Promise<repo.UnparsedRow | null> {
  const seen = await repo.findUnparsed(db, id);
  if (seen?.chatId) await repo.lockChatDialog(db, { channel: seen.channel, chatId: seen.chatId });
  return repo.lockUnparsed(db, id);
}

export async function closeUnparsed(db: PoolClient, me: Principal, id: string, input: CloseInput): Promise<void> {
  const taskId = input.taskId ?? null;
  if (!sees(me)) throw notFound();
  const m = await locked(db, id);
  if (!m) throw (await repo.wasThere(db, id)) ? conflict('Это сообщение уже закрыто или разобрано', 'already_closed') : notFound();
  const said = contentOf(m.payload);
  const answer = closeAnswer(input, said.text, waitsAnswer(m, said));
  if (taskId) await handOver(db, me, m, taskId);
  if (answer && m.chatId) {
    await enqueue(db, me.orgId, m.channel, m.chatId, [answer]);
    if (input.reason === 'clarify') await expectClarify(db, m.channel, m.chatId, { story: said.text ?? 'Житель прислал фото.', until: new Date(Date.now() + ASK_MS).toISOString() });
  }
  await repo.closeMessage(db, m, me.userId);
  if (m.state === 'held' && m.chatId) await repo.dropWords(db, { channel: m.channel, chatId: m.chatId, eventId: m.eventId });
  await closeSignals(db, { kind: 'unparsed', subjectId: id, reason: taskId ? 'task_created' : 'closed' });
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'channel.close', objectType: 'incoming', objectId: id, details: { taskId, reason: m.reason, ...(answer ? { answer: input.reason } : {}) } });
}

const MEMO = `Программа сейчас не отвечает, ваше сообщение пока никто не прочитал.
Если пахнет газом, что-то горит, искрит или кто-то застрял, не ждите: 112, газ 104.`;

/** Памятка на случай, когда не отвечает само ядро. Телефоны — только согласованные организацией. */
export async function memo(db: PoolClient): Promise<{ text: string }> {
  const phones = (await agreedTopic(db, 'emergency_phones'))?.text;
  return { text: [MEMO, ...(phones ? [phones] : []), 'Когда программа заработает, мы ответим здесь.'].join('\n\n').slice(0, 4000) };
}
