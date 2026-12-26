// Свои находки перед четвёртым ревью: время отключения исправили, а обращения им уже закрыты. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { at, Kit } from '../../../testing/outages.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест время отключения');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
});
afterAll(async () => k?.close());

const row = async (id: string) => (await k.sql(`select status, outage_link as link, attention_reason as why from core.tasks where id = $1`, [id])).rows[0];
const CLOSED = { status: 'closed', link: 'linked' };
const BACK = { status: 'new', link: 'check', why: 'outage_check' };
/** Жалобы, поступившие столько минут назад, закрыты отключением. */
const linked = async (outageId: string, h: 'h1' | 'h2' | 'h3', minutes: number[]) => {
  const ids: string[] = [];
  for (const m of minutes) ids.push((await k.phone(h, 'нет холодной воды', { receivedAt: at(-m) })).id);
  const { items } = await k.ok('lead', 'POST', `/outages/${outageId}/tasks`, { taskIds: ids });
  expect(items.map((i: { linked: boolean }) => i.linked)).toEqual(ids.map(() => true));
  return ids;
};

describe.skipIf(!url)('4: время отключения исправили', () => {
  it('[4-C6] восстановили раньше, чем поступила жалоба — она снова у диспетчера; прежние остаются закрытыми', async () => {
    const o = await k.outage('lead', [k.place('h1')], { actualStartAt: at(-120) });
    const [early, late] = await linked(o.id, 'h1', [90, 30]);
    const done = await k.ok('lead', 'POST', `/outages/${o.id}/restore`, { restoredAt: at(-60) });
    expect(done.state).toBe('finished');
    expect(await row(early!)).toMatchObject(CLOSED);
    expect(await row(late!)).toMatchObject(BACK);
    // Воды уже нет не из-за отключения: связать снова нельзя, только на ремонт.
    const again = await k.ok('lead', 'POST', `/outages/${o.id}/tasks`, { taskIds: [late] });
    expect(again.items[0]).toMatchObject({ linked: false, code: 'not_covered' });
    expect((await k.call('lead', 'POST', `/tasks/${late}/outage-repair`, {})).status).toBe(200);
  });

  it('[4-C6] восстановили по частям: возвращаются только жалобы этого дома', async () => {
    const o = await k.outage('lead', [k.place('h2'), k.place('h3')], { actualStartAt: at(-120) });
    const [here] = await linked(o.id, 'h2', [30]);
    const [other] = await linked(o.id, 'h3', [30]);
    await k.ok('lead', 'POST', `/outages/${o.id}/restore`, { places: [k.place('h2')], restoredAt: at(-60) });
    expect(await row(here!)).toMatchObject(BACK);
    expect(await row(other!)).toMatchObject(CLOSED);
    await k.ok('lead', 'POST', `/outages/${o.id}/restore`, {});
    expect(await row(other!)).toMatchObject(CLOSED);
  });

  it('[4-C6] отключение началось позже — жалоба до него снова у диспетчера; срок окончания ничего не меняет', async () => {
    const o = await k.outage('lead', [k.place('h1')], { actualStartAt: at(-120) });
    const [before, during] = await linked(o.id, 'h1', [100, 30]);
    await k.ok('lead', 'POST', `/outages/${o.id}/terms`, { plannedEndAt: at(60) });
    expect(await row(before!)).toMatchObject(CLOSED);
    await k.ok('lead', 'POST', `/outages/${o.id}/terms`, { actualStartAt: at(-60) });
    expect(await row(before!)).toMatchObject(BACK);
    expect(await row(during!)).toMatchObject(CLOSED);
    await k.ok('lead', 'POST', `/outages/${o.id}/restore`, {});
  });
});
