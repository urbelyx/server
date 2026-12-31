// Сообщение жителя сначала записано, потом разобрано: сбой разбора, остановка ядра и два разбора разом его не теряют и не удваивают.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { url } from '../../../testing/db.ts';
import { lockChat, take } from '../repo/incoming.ts';
import { recoverIncoming, runIncoming, runIncomingCleanup } from '../service/incoming.ts';
import { BROKEN, queueKit, type QueueKit } from '../../../testing/queue-kit.ts';

let q: QueueKit;
beforeAll(async () => {
  if (url) q = await queueKit('Тест очереди входящих');
});
afterEach(async () => void (await q?.breakTasks(false)));
afterAll(async () => q?.k.close());
const GAS = `Пахнет газом, ${BROKEN}`;
const signals = async () => (await q.k.sql(`select ended_at is null as open, end_reason from core.signals where org_id = $1 and kind = 'unparsed' order by opened_at`, [q.k.orgId])).rows;

describe.skipIf(!url)('записано раньше, чем разобрано', () => {
  it('[5-1] опасное разобрано сразу, обычные слова ждут паузы вместе с записью; после разбора слов в очереди нет', async () => {
    const [danger, calm] = [q.someone(), q.someone()];
    await danger.send({ text: 'Пахнет газом' });
    expect(await q.row(danger.chat)).toEqual([{ state: 'done', attempts: 1, error: null, urgent: true, payload: null }]);
    await calm.send({ text: 'Капает кран' });
    expect(await q.row(calm.chat)).toMatchObject([{ state: 'held', payload: { text: 'Капает кран' } }]);
    await calm.read();
    expect(await q.row(calm.chat)).toMatchObject([{ state: 'done', payload: null }]);
  });

  it('[5-2] разбор опасного сломался: бот ответ получил, диспетчер — сигнал после первой же неудачи, житель — памятку; починили — заявка одна, сигнал снят', async () => {
    const p = q.someone();
    await q.breakTasks(true);
    await p.send({ text: GAS });
    expect(await q.row(p.chat)).toMatchObject([{ state: 'new', attempts: 1, error: 'failed', urgent: true, payload: { text: GAS } }]);
    expect(await q.k.run()).toContain('duty:unparsed');
    expect((await q.unparsed()).body.items).toMatchObject([{ text: GAS, danger: true, attempts: 1, reason: 'failed', about: 'message', residentName: 'Тест Житель' }]);
    expect(await p.read()).toContain('104');
    await q.breakTasks(false);
    await q.again();
    expect(await p.tasks()).toHaveLength(1);
    expect(await signals()).toEqual([{ open: false, end_reason: 'parsed' }]);
    expect((await q.unparsed()).body).toEqual({ items: [], waiting: { count: 0, oldestAt: null } });
    expect(await p.read()).toContain('Об опасности уже сообщил в диспетчерскую');
  });

  it('[5-3] неразбираемое не держит ни новое сообщение об опасности, ни остальных; после четырёх попыток оно у человека', async () => {
    const p = q.someone();
    await q.breakTasks(true);
    await p.send({ text: GAS });
    await p.send({ text: 'Застряли в лифте' });
    expect(await p.tasks()).toMatchObject([{ hazard: 'lift_trapped' }]);
    await q.again(5);
    expect(await q.row(p.chat)).toMatchObject([{ state: 'stuck', attempts: 4 }, { state: 'done' }]);
    expect((await p.read()).match(/не смогла разобрать/g)).toHaveLength(1);
    await p.send({ text: 'Искрит щиток' });
    expect(await q.row(p.chat)).toMatchObject([{ state: 'stuck' }, { state: 'done' }, { state: 'done' }]);
    // Ядро запустили снова, уже с исправлением: последняя попытка сама.
    await q.breakTasks(false);
    await recoverIncoming(q.k.t.appPool);
    await q.job();
    expect((await q.row(p.chat))[0]).toMatchObject({ state: 'done', payload: null });
    expect(await p.read()).not.toContain('не смогла разобрать');
  });
});

describe.skipIf(!url)('остановка ядра и несколько разборов разом', () => {
  /** Ядро взяло сообщение и остановилось: записи о разборе нет. */
  const stopped = (chat: string, attempts: number) => q.k.sql(
    `insert into channel.events (org_id, channel, event_id, chat_id, payload, sent_at, urgent, state, attempts, try_after) values ($1, 'max', $2, $3, $4, now(), true, 'new', $5, now() + interval '1 minute')`,
    [q.k.orgId, `stopped-${chat}`, chat, { eventId: `stopped-${chat}`, channel: 'max', kind: 'message', chat: { id: chat, kind: 'dialog' }, sender: { id: chat, name: 'Тест Житель' },
      text: 'Пахнет газом', sentAt: new Date().toISOString() }, attempts]);
  const tasksOf = async (chat: string) => (await q.k.sql('select 1 from channel.task_links where org_id = $1 and chat_id = $2', [q.k.orgId, chat])).rowCount;

  it('[5-4] прерванный разбор продолжается после запуска, заявка одна', async () => {
    await stopped('cut', 1);
    await q.job();
    expect(await tasksOf('cut')).toBe(0);
    await recoverIncoming(q.k.t.appPool);
    await q.job();
    await q.job();
    expect([await tasksOf('cut'), (await q.row('cut'))[0]!.state]).toEqual([1, 'done']);
  });

  it('[5-5] ядро четыре раза остановилось на одном сообщении: дальше его читает человек, и запуск ядра его больше не трогает', async () => {
    await stopped('crash', 4);
    for (let i = 0; i < 2; i += 1) {
      await recoverIncoming(q.k.t.appPool);
      await q.again();
      expect(await q.row('crash')).toMatchObject([{ state: 'stuck', error: 'crashed', urgent: true }]);
    }
    expect((await q.unparsed()).body.items).toMatchObject([{ reason: 'crashed', text: 'Пахнет газом' }]);
    expect(await q.k.run()).toContain('duty:unparsed');
  });

  it('[5-6] два ядра берут одно сообщение — достаётся одному', async () => {
    await stopped('twice', 0);
    await q.k.sql(`update channel.events set try_after = now() where org_id = $1 and chat_id = 'twice'`, [q.k.orgId]);
    const grab = () => withOrg(q.k.t.appPool, q.k.orgId, async (db) => {
      await lockChat(db, q.k.orgId, 'max', 'twice');
      return take(db, 'max', 'twice');
    });
    expect((await Promise.all(Array.from({ length: 8 }, grab))).filter(Boolean)).toHaveLength(1);
  });

  it('[5-7] сорок жителей и повторы бота разом, фоновая проверка идёт тут же: у каждого ровно одна заявка', async () => {
    const people = Array.from({ length: 40 }, () => q.someone());
    const send = (p: (typeof people)[number], eventId: string) => p.send({ eventId, text: 'Пахнет газом' });
    const both = people.flatMap((p) => [send(p, `once-${p.id}`), send(p, `once-${p.id}`)]);
    const answers = await Promise.all([...both, runIncoming(q.k.t.appPool), runIncoming(q.k.t.appPool)]);
    expect(answers.filter((a) => a && a.duplicate)).toHaveLength(40);
    await q.job();
    const { rows } = await q.k.sql(`select count(*)::int as n from channel.task_links where org_id = $1 and chat_id = any($2) group by chat_id`, [q.k.orgId, people.map((p) => p.chat)]);
    expect(rows.map((r) => r.n)).toEqual(Array(40).fill(1));
  }, 30_000);
});

describe.skipIf(!url)('порядок, задержка и хранение', () => {
  it('[5-8] слова из разговора не разбираются: кнопка ждёт их, а когда они ушли человеку — срабатывает', async () => {
    const p = q.someone();
    await p.send({ text: 'Капает кран' });
    await q.k.sql(`update channel.dialogs set state = '{"step":"address","draft":{"problem":5}}' where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId]);
    await p.send({ kind: 'button', button: 'menu' });
    expect(await q.row(p.chat)).toMatchObject([{ state: 'held', attempts: 1, error: 'failed' }, { state: 'new', attempts: 0 }]);
    await q.again(4);
    expect(await q.row(p.chat)).toMatchObject([{ state: 'stuck', payload: { text: 'Капает кран' } }, { state: 'done' }]);
    expect(await p.read()).toContain('не смогла разобрать');
  });

  it('[5-9] слова, оставшиеся от прежней версии ядра, при сбое разбора тоже попадают к человеку', async () => {
    const p = q.someone();
    await p.send({ text: 'Капает кран' });
    await q.k.sql(`delete from channel.events where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId]);
    await q.k.sql(`update channel.dialogs set state = '{"step":"address","draft":{"problem":5}}' where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId]);
    for (let i = 0; i < 4; i += 1) await p.read();
    expect(await q.row(p.chat)).toMatchObject([{ state: 'stuck', attempts: 4, payload: { text: 'Капает кран' } }]);
  });

  it('[5-27] возвращались на прежнюю версию, и слова разобрала она: запись о них при запуске закрывается, ждущие паузы остаются', async () => {
    const [p, w] = [q.someone(), q.someone()];
    await p.send({ text: 'Капает кран' });
    await w.send({ text: 'Капает кран' });
    await q.k.sql(`update channel.dialogs set pending = '{}', process_after = null where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId]);
    await recoverIncoming(q.k.t.appPool);
    expect(await q.row(p.chat)).toMatchObject([{ state: 'done', payload: null }]);
    expect(await q.row(w.chat)).toMatchObject([{ state: 'held', payload: { text: 'Капает кран' } }]);
  });

  it('[5-10] сообщение дошло через час — заявка говорит, когда его написали; следующая, поданная вовремя, — нет', async () => {
    const p = q.someone();
    const at = new Date(Date.now() - 3_600_000);
    await p.send({ text: 'Пахнет газом', sentAt: at.toISOString() });
    const time = at.toLocaleTimeString('ru-RU', { timeZone: 'Asia/Yekaterinburg', hour: '2-digit', minute: '2-digit' });
    const [task] = await p.tasks();
    expect(task.description).toContain(`в ${time}, сообщение дошло с задержкой.`);
    await q.over(task.id);
    await p.send({ text: 'Искрит щиток' });
    expect((await p.tasks()).at(-1).description).not.toContain('с задержкой');
  });

  it('[5-11] номера разобранных хранятся три месяца, неразобранное — пока не закроет человек', async () => {
    const old = (id: string, state: string, payload: object | null) => q.k.sql(
      `insert into channel.events (org_id, channel, event_id, received_at, state, payload, chat_id) values ($1, 'max', $2, now() - interval '91 days', $3, $4, 'old')`, [q.k.orgId, id, state, payload]);
    await old('old-done', 'done', null);
    await old('old-stuck', 'stuck', { text: 'Слова' });
    await runIncomingCleanup(q.k.t.appPool);
    expect((await q.k.sql(`select event_id from channel.events where org_id = $1 and chat_id = 'old'`, [q.k.orgId])).rows).toEqual([{ event_id: 'old-stuck' }]);
  });
});

describe.skipIf(!url)('возврат на прежнюю версию ядра', () => {
  it('[5-28] при возврате на прежнюю версию диспетчер получил неразобранное файлом: новая версия само не разбирает, а показывает человеку и зовёт его', async () => {
    const p = q.someone();
    await q.breakTasks(true);
    await p.send({ text: GAS });
    await q.breakTasks(false);
    // То же делает установка: infra, deploy/bin/queue-lib.sh, TO_PEOPLE_SQL.
    await q.k.sql(`update channel.events set state = 'stuck', error = null, try_after = null where org_id = $2 and chat_id = $1`, [p.chat, q.k.orgId]);
    await q.k.sql(`update core.signals set ended_at = now(), end_reason = 'version_back' where org_id = $1 and kind = 'unparsed' and ended_at is null`, [q.k.orgId]);
    await recoverIncoming(q.k.t.appPool);
    await q.again();
    expect(await p.tasks()).toEqual([]);
    const mine = (await q.unparsed()).body.items.filter((m: { text: string }) => m.text === GAS);
    expect(mine).toMatchObject([{ reason: 'failed', danger: true }]);
    expect((await signals()).at(-1)).toMatchObject({ open: true });
    await q.k.call('duty', 'POST', `/resident-messages/unparsed/${mine[0].id}/close`, { reason: 'no_work' });
  });
});
