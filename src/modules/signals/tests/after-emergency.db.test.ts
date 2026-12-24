// Свои находки перед четвёртым ревью: дом исправили у живой аварии, заявка после «Авария устранена». Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';
let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест 4-А');
  await k.person('duty', ['dispatcher']);
  await k.person('duty2', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());
let n = 10;
const house = async () => {
  const text = `ул. Выдуманная, ${++n}`;
  return { houseId: (await k.sql(`insert into core.houses (org_id, address) values ($1,$2) returning id`, [k.orgId, { text }])).rows[0].id as string, text };
};
const em = async (m = 0) => (await k.run(m)).filter((x) => x.endsWith(':emergency'));
const t = async (id: string) => (await k.sql(`select status, hazard, emergency_group g, address->>'text' a from core.tasks where id=$1`, [id])).rows[0];
const open = async (id: string) => (await k.sql(`select s.* from core.signals s join core.tasks t on s.subject_id = coalesce(t.emergency_group,t.id) where t.id=$1 and s.kind='emergency' and s.ended_at is null`, [id])).rows[0];
describe.skipIf(!url)('4: авария, правка дома и «Авария устранена»', () => {
  const pair = async () => {
    const x = await house();
    const a = await k.phoneCall('Пахнет газом в подъезде', k.ids.wt!, x.houseId);
    await em();
    const s = await open(a);
    expect((await k.call('duty', 'POST', `/signals/${s.id}/confirm`)).status).toBe(200);
    const b = await k.phoneCall('Пахнет газом', k.ids.wt!, x.houseId);
    expect((await t(b)).g).toBe((await t(a)).g);
    return { a, b, x };
  };
  it('[4-A1] в группе у одной заявки исправили дом — о новом доме зовут, прежний дом не теряется при отмене', async () => {
    const { a, b } = await pair();
    await em();
    const y = await house();
    const r = await k.call('duty', 'PATCH', `/tasks/${b}`, { address: y });
    expect(r.status).toBe(200);
    const sent = await em(1);
    const c = await k.call('duty', 'POST', `/tasks/${a}/cancel`, { reason: 'Лишняя' });
    expect(c.status).toBe(409);
    expect(sent.length).toBeGreaterThan(0);
    expect((await t(b)).g).not.toBe((await t(a)).g);
  });
  it('[4-A2] у принятой аварии исправили дом — о новом доме сообщают', async () => {
    const a = await k.phoneCall('Пахнет газом в подъезде', k.ids.wt!, (await house()).houseId);
    await em();
    await k.call('duty', 'POST', `/signals/${(await open(a)).id}/accept`);
    await k.call('chief', 'PATCH', `/tasks/${a}`, { address: await house() });
    expect((await em(1)).length).toBeGreaterThan(0);
  });});

describe.skipIf(!url)('4: после «Авария устранена»', () => {
  it('[4-A3] после «Авария устранена» заявка без исполнителя — «не взяли» как у обычной', async () => {
    await k.sql(`update core.signals set ended_at=now(), end_reason='cause_gone' where org_id=$1 and ended_at is null`, [k.orgId]);
    await k.sql(`update core.tasks set quiet=true where org_id=$1`, [k.orgId]);
    await k.call('admin', 'PATCH', `/services/${k.ids.svc}`, { notTakenMinutes: 15 });
    const a = await k.phoneCall('Прорвало трубу, хлещет кипяток', k.ids.wt!, (await house()).houseId);
    const o = await k.phoneCall('Капает кран', k.ids.wt!, (await house()).houseId);
    await em(); expect((await k.end(a)).status).toBe(200);
    const { runEscalation } = await import('../../tasks/index.ts');
    await runEscalation(k.t.appPool, new Date(Date.now() + 40 * 60_000));
    await k.run(41);
    const kinds = async (id: string) => (await k.sql(`select kind from core.signals where task_id=$1 and ended_at is null`, [id])).rows.map((r) => r.kind);
    expect(await kinds(a)).toEqual(await kinds(o));
  });
  it('[4-A4] аварию устранили, потом передали другой службе — ей сообщают, как об обычной', async () => {
    const { runPushFor } = await import('../../push/index.ts');
    const other = (await k.call('admin', 'POST', '/services', { title: 'Другая', deliveryMode: 'manual' })).body.id;
    await k.person('chiefb', ['chief'], 'chief', other);
    const res: Record<string, string[]> = {};
    for (const text of ['Капает кран', 'Прорвало трубу, хлещет кипяток']) {
      const a = await k.phoneCall(text, k.ids.wt!, (await house()).houseId);
      await em(); if (text[0] === 'П') await k.end(a);
      expect((await k.call('duty', 'POST', `/tasks/${a}/transfer`, { serviceId: other, reason: 'Их дом' })).status).toBe(200);
      const got: string[] = [];
      await runPushFor(k.t.appPool, k.orgId, { send: async (m) => { got.push(`${m.token.split('-token-')[0]!.split('.')[1]}:${m.data.type}`); return { ok: true }; } }, { warn: () => undefined });
      await k.run(); res[text] = got.filter((x) => x.startsWith('chiefb'));
    }
    expect(res['Прорвало трубу, хлещет кипяток']).toEqual(res['Капает кран']);
  });
});

describe.skipIf(!url)('4: опасность вернулась', () => {
  it.each(['газ перекрыли, но пахнет', 'Запах газа устранён. Потом опять'])('[4-A5] после «Авария устранена» в описании «%s» — авария снова', async (text) => {
    const a = await k.phoneCall('Пахнет газом в подъезде', k.ids.wt!, (await house()).houseId);
    await em();
    expect((await k.end(a)).status).toBe(200);
    expect((await k.call('duty', 'PATCH', `/tasks/${a}`, { description: text })).status).toBe(200);
    await em();
    expect(await open(a)).toBeTruthy();
  });
});
