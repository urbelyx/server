// Сбой в одном месте не должен останавливать сигналы: одна испорченная запись, молчащий Firebase, длинная очередь обычных уведомлений.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import type { Sender } from '../../push/index.ts';
import { runForOrg } from '../service/run.ts';
import { Kit } from './kit.ts';

let k: Kit;
const quiet = { warn: () => undefined };
/** Проверка сигналов без отправки: так она идёт в работе, отправка на телефоны — отдельно. Только своя организация: в базе проверок их сотни. */
const settle = () => runForOrg(k.t.appPool, k.orgId, null, quiet);
const danger = async (n: number) => {
  const { rows } = await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${n}` }]);
  return (await k.phoneCall('Пахнет газом', k.ids.wt, rows[0].id))!;
};
const opened = async (taskId: string) => (await k.signal('emergency', taskId)) as { id: string; step: number } | undefined;

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест сигналы не встают');
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('сигналы не встают', () => {
  it('на одном сигнале ядро ошибается — остальные идут своим порядком, а он сам повторяется', async () => {
    const [bad, good] = [await danger(101), await danger(102)];
    await k.sql(`create function test_bad_signal() returns trigger language plpgsql as $$ begin raise exception 'сбой'; end $$`);
    await k.sql(`create trigger test_bad_signal before update on core.signals for each row when (new.task_id = '${bad}' and new.step >= 0) execute function test_bad_signal()`);
    try {
      expect(await k.run()).toEqual(['duty:emergency']);
      expect([(await opened(bad))!.step, (await opened(good))!.step]).toEqual([-1, 0]);
    } finally {
      await k.sql('drop function test_bad_signal cascade');
    }
    expect(await k.run()).toEqual(['duty:emergency']);
    expect((await opened(bad))!.step).toBe(0);
  });

  it('Firebase не отвечает и держит отправку — новая авария всё равно сразу видна в панели', async () => {
    await danger(103);
    await settle();
    let release = () => undefined as void;
    const stuck = new Promise<void>((done) => { release = done; });
    let asked = () => undefined as void;
    const waiting = new Promise<void>((done) => { asked = done; });
    const sender: Sender = { send: async () => { asked(); await stuck; return { ok: true }; } };
    const sending = runForOrg(k.t.appPool, k.orgId, sender, quiet);
    await waiting;
    const fresh = await danger(104);
    await settle();
    expect((await opened(fresh))!.step).toBe(0);
    release();
    await sending;
    await k.run();
  });

  it('обычных уведомлений ждёт больше, чем уходит за раз, — аварийное уходит первым', async () => {
    const other = await k.phoneCall('Нет отопления', k.ids.wt, null);
    const { rows: [s] } = await k.sql(`insert into core.signals (org_id, kind, subject_id, task_id, service_id, opened_at, next_at)
      select org_id, 'needs_manual', id, id, service_id, now(), now() + interval '1 day' from core.tasks where id = $1 returning id`, [other]);
    await k.sql(`insert into core.people (org_id, name, roles) select $1, 'Очередь ' || n, '{worker}' from generate_series(1, 150) n`, [k.orgId]);
    await k.sql(`insert into core.signal_recipients (org_id, signal_id, person_id, reason, step, round, created_at, try_at)
      select $1, $2, id, 'person', 0, 1, now() - interval '1 hour', now() - interval '1 hour' from core.people where org_id = $1 and name like 'Очередь %'`, [k.orgId, s.id]);
    await danger(105);
    expect(await k.run()).toEqual(['duty:emergency']);
  });
});
