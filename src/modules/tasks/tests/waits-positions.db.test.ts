// Стык двух решений от 26.12: ожидание заявки и права по должности в службе. Мастер ЖЭУ помогает соседям работником.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { runPushFor, type Sender } from '../../push/index.ts';
import { Kit } from '../../signals/tests/kit.ts';
import { runWaits } from '../index.ts';

let k: Kit;
const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yekaterinburg' }).format(new Date(Date.now() + n * 86_400_000));
const hold = async (who: string, id: string, n = 2) => {
  const r = await k.call(who, 'POST', `/tasks/${id}/wait`, { reason: 'material', until: day(n) });
  return r.status === 200 ? 200 : `${r.status} ${r.body.error?.code ?? r.body.code}`;
};
const resume = async (who: string, id: string) => (await k.call(who, 'DELETE', `/tasks/${id}/wait`)).status;

/** Заявка службы, отданная человеку её начальником. */
async function given(wt: string, chief: string, to: string): Promise<string> {
  const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: wt, title: 'Кран', address: { text: 'ул. Стыковая, 3' } })).body;
  expect((await k.call(chief, 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids[to] })).status).toBe(200);
  return id;
}
const here = (to: string) => given(k.ids.wt!, 'chief', to);
const there = (to: string) => given(k.ids.wtb!, 'chiefb', to);

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест ожидание и должность');
  k.ids.b = (await k.call('admin', 'POST', '/services', { title: 'Соседи', deliveryMode: 'manual' })).body.id;
  k.ids.wtb = (await k.call('admin', 'POST', '/work-types', { code: 'wpb', title: 'Краны', dueMinutes: 120, serviceId: k.ids.b })).body.id;
  await k.person('worker', ['worker'], 'worker');
  await k.person('chief', ['chief'], 'chief');
  await k.person('workerb', ['worker'], 'worker', k.ids.b);
  await k.person('chiefb', ['chief'], 'chief', k.ids.b);
  await k.person('duty', ['dispatcher']);
  await k.person('both', ['master'], 'master');
  await k.sql(`insert into core.service_members (org_id, service_id, person_id, position) values ($1, $2, $3, 'worker')`, [k.orgId, k.ids.b, k.ids.both]);
}, 60_000);
afterAll(async () => k?.close());

describe.skipIf(!url)('ожидание и должность в службе', () => {
  it('в своей службе мастер откладывает и продолжает за бригаду', async () => {
    const id = await here('worker');
    expect([await hold('both', id), await resume('both', id)]).toEqual([200, 200]);
  });

  it('где он работник: свою откладывает и продолжает, чужую не видит, снять чужое ожидание не может', async () => {
    const [own, other] = [await there('both'), await there('workerb')];
    expect([await hold('both', own), await resume('both', own)]).toEqual([200, 200]);
    expect(await hold('workerb', other)).toBe(200);
    expect(await hold('both', other, 3)).toMatch(/^404/);
    expect(await resume('both', other)).toBe(404);
    expect((await k.task(other)).wait).toMatchObject({ until: day(2), by: { id: k.ids.workerb } });
  });

  it('начальник соседей — у себя да, в чужой службе нет; диспетчер видит, но не откладывает', async () => {
    const [a, b] = [await here('both'), await there('both')];
    expect([await hold('chiefb', b), await hold('chiefb', a), await hold('duty', b)]).toEqual([200, expect.stringMatching(/^404/), expect.stringMatching(/^403/)]);
    expect([await resume('duty', b), await resume('chiefb', a), await resume('chiefb', b)]).toEqual([403, 404, 200]);
  });

  it('дальше 30 дней мастер не может нигде, начальник — в своей службе', async () => {
    const [a, b] = [await here('worker'), await there('both')];
    expect([await hold('both', a, 40), await hold('both', b, 40)]).toEqual([expect.stringMatching(/^403/), expect.stringMatching(/^403/)]);
    expect([await hold('chief', a, 40), await hold('chiefb', b, 40)]).toEqual([200, 200]);
  });

  it('пришёл день: уведомление ему самому; исполнителя нет — только руководителям этой службы, а он там работник', async () => {
    const [own, sick] = [await there('both'), await there('workerb')];
    expect([await hold('both', own), await hold('workerb', sick)]).toEqual([200, 200]);
    await k.absent('workerb');
    const got: string[] = [];
    const sender: Sender = { send: async (m) => { got.push(`${m.token.split('-token-')[0]!.split('.')[1]!}:${m.data.type}:${m.data.taskId}`); return { ok: true }; } };
    const push = () => runPushFor(k.t.appPool, k.orgId, sender, { warn: () => undefined });
    await push();
    got.length = 0;
    await runWaits(k.t.appPool, new Date(`${day(2)}T08:30:00+05:00`));
    await push();
    const of = (id: string) => got.filter((x) => x.includes(':wait_over') && x.endsWith(id));
    expect([of(own), of(sick)]).toEqual([[`both:wait_over:${own}`], [`chiefb:wait_over_away:${sick}`]]);
    await k.back('workerb');
  });
});
