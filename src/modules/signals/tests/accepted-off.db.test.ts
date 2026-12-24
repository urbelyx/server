// Аварию принял диспетчер, а его отключили: сигнал не остаётся без хозяина. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест 4-Д');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
});
afterAll(async () => k?.close());

describe.skipIf(!url)('принявшего аварию отключили', () => {
  it('[4-A7] сигнал сразу идёт к другим', async () => {
    const gone = await k.person('gone', ['dispatcher']);
    await k.shift('gone', -60, 600);
    const house = (await k.sql(`insert into core.houses (org_id, address) values ($1, '{"text":"ул. Выдуманная, 1"}') returning id`, [k.orgId])).rows[0].id;
    const id = await k.phoneCall('Пахнет газом в подъезде', k.ids.wt!, house);
    await k.run();
    expect((await k.call('gone', 'POST', `/signals/${(await k.signal('emergency', id)).id}/accept`)).status).toBe(200);
    expect((await k.call('admin', 'PATCH', `/people/${gone}`, { active: false, reason: 'Приказ' })).status).toBe(200);
    const sent = (await k.run(1)).filter((x) => x.endsWith(':emergency'));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent).not.toContain('gone:emergency');
  });
});
