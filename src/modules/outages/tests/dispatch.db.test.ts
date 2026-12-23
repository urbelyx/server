// Отключение рядом с подбором исполнителя и чужими домами: подбор не идёт мимо решения диспетчера. Данные выдуманные.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { at, Kit } from '../../../testing/outages.ts';
import { runDispatch } from '../../tasks/index.ts';

let k: Kit;
let water: { id: string };
const run = () => runDispatch(k.t.appPool, new Date());
const offers = async (id: string) => ((await k.ok('disp', 'GET', `/tasks/${id}/offers`)).items as { status: string }[]).map((o) => o.status);
const repair = (id: string) => k.ok('disp', 'POST', `/tasks/${id}/outage-repair`, {});

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест отключений и подбора');
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ВОДА', workTypeId: k.ids.wt }] });
  await k.ok('admin', 'PATCH', '/settings', { taskOffers: true });
  await k.ok('admin', 'PATCH', `/services/${k.ids.b}`, { deliveryMode: 'on_duty' });
  await k.ok('admin', 'PATCH', `/work-types/${k.ids.wt}`, { specialties: ['plumber'] });
  await k.person('worker', ['worker'], k.ids.b, 'worker');
  await k.ok('admin', 'PUT', `/people/${k.ids.worker}/specialties`, { specialties: ['plumber'] });
  await k.ok('admin', 'POST', `/services/${k.ids.b}/duty`, { personId: k.ids.worker, startsAt: at(-60), endsAt: at(480) });
  water = await k.outage('lead', [k.place('h4')]);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('подбор исполнителя', () => {
  it('ждёт проверки связи — никому не предлагается; «на ремонт» начинает подбор', async () => {
    const { id } = await k.phone('h4', 'нет воды');
    await run();
    expect(await offers(id)).toEqual([]);
    expect(await repair(id)).toMatchObject({ status: 'new', assigneeId: null, outage: null, needsAttention: false });
    await run();
    expect(await offers(id)).toEqual(['offered']);
  });

  it('связь подтвердили у заявки, которую уже предлагают, — предложения отозваны, принять нельзя; потом «на ремонт» — заново', async () => {
    const { id } = await k.phone('h4', 'нет воды');
    await repair(id);
    await run();
    expect(await offers(id)).toEqual(['offered']);
    expect((await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [id] })).items[0].linked).toBe(true);
    expect(await offers(id)).not.toContain('offered');
    expect((await k.call('worker', 'POST', `/tasks/${id}/offer/accept`)).status).toBeGreaterThanOrEqual(400);
    await run();
    expect(await k.task(id)).toMatchObject({ status: 'closed', resolution: 'outage', dispatch: null });
    await repair(id);
    await run();
    expect(await offers(id)).toContain('offered');
  });
});

describe.skipIf(!url)('дом другой организации', () => {
  it('жалоба остаётся у диспетчера и до проверки связи, и после «на ремонт»', async () => {
    await k.foreignHouse('h4');
    const { id } = await k.phone('h4', 'нет воды');
    const waiting = { serviceId: k.ids.a, status: 'new', assigneeId: null, needsAttention: true, attentionReason: 'foreign_house' };
    expect(await k.task(id)).toMatchObject({ ...waiting, outage: { id: water.id, link: 'check' } });
    expect(await repair(id)).toMatchObject({ ...waiting, outage: null });
    await run();
    expect(await offers(id)).toEqual([]);
  });

  it('связь с отключением подтверждается и по чужому дому', async () => {
    const { id } = await k.phone('h4', 'нет воды');
    await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [id] });
    expect(await k.task(id)).toMatchObject({ status: 'closed', resolution: 'outage', needsAttention: false });
  });
});

describe.skipIf(!url)('итоги закрытия после всех миграций', () => {
  it('база принимает все значения договора и не принимает другое', async () => {
    const kinds = JSON.parse(readFileSync('contract/openapi.json', 'utf8')).components.schemas.TaskResolutionKind.enum as string[];
    expect([...kinds].sort()).toEqual(['consultation', 'contacts_given', 'outage', 'passed_to_partner', 'solved_by_phone']);
    const { id } = await k.phone('h1', 'течёт кран');
    const set = (kind: string) => k.sql(`update core.tasks set resolution_kind = $2, status = 'closed', closed_at = now() where id = $1`, [id, kind]);
    for (const kind of kinds) await set(kind);
    await expect(set('other')).rejects.toThrow('tasks_resolution_kind_check');
  });
});
