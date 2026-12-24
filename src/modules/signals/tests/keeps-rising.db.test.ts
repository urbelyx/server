// Непринятый сигнал поднимается по срокам, что бы ни происходило вокруг: новые звонки, правки программ (свои находки 24.12.2026).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест подъём');
  await k.person('duty', ['dispatcher']);
  await k.person('next', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('boss', ['director']);
  await k.shift('duty', -60, 600);
  await k.sql(`update core.organizations set signals_since = now() - interval '1 hour' where id = $1`, [k.orgId]);
});
afterAll(async () => k?.close());

/** Три обращения о том же по одному дому — «возможная авария». */
async function group(): Promise<{ house: string; task: string }> {
  const house = (await k.sql(`insert into core.houses (org_id, address) values ($1, '{"text":"ул. Выдуманная, 9"}') returning id`, [k.orgId])).rows[0].id;
  const [task] = [await k.phoneCall('Нет отопления', k.ids.wt, house), await k.phoneCall('Нет отопления', k.ids.wt, house), await k.phoneCall('Нет отопления', k.ids.wt, house)];
  return { house, task };
}
const emergencies = async (afterMin: number) => (await k.run(afterMin)).filter((x) => x.endsWith('emergency'));

describe.skipIf(!url)('[4-S1] новые звонки не откладывают подъём', () => {
  it('звонок через три минуты сообщён, а шире сигнал всё равно идёт через пять минут от первого', async () => {
    const { house } = await group();
    expect(await emergencies(0)).toEqual(['chief:emergency', 'duty:emergency']);
    await k.phoneCall('Нет отопления', k.ids.wt, house);
    expect(await emergencies(3)).toEqual(['chief:emergency', 'duty:emergency']);
    await k.phoneCall('Нет отопления', k.ids.wt, house);
    expect(await emergencies(4)).toEqual(['chief:emergency', 'duty:emergency']);
    expect(await emergencies(6)).toEqual(['chief:emergency', 'duty:emergency', 'next:emergency']);
    // Звонок пришёл ровно к сроку: это тоже подъём, а не повтор той же ступени.
    await k.phoneCall('Нет отопления', k.ids.wt, house);
    expect(await emergencies(17)).toContain('boss:emergency');
    await k.sql(`update core.tasks set status = 'closed' where org_id = $1`, [k.orgId]);
    await k.run(18);
  });
});

describe.skipIf(!url)('[4-S2] правка от программы — не работа человека', () => {
  const overdue = async () => {
    const id = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await k.sql(`update core.tasks set due_at = now() - interval '1 minute' where id = $1`, [id]);
    await k.run();
    const s = await k.signal('overdue', id);
    expect((await k.call('chief', 'POST', `/signals/${s.id}/accept`)).status).toBe(200);
    return id;
  };
  const edited = (id: string, actor: string) => k.sql(
    `insert into audit.journal (org_id, actor_id, action, object_type, object_id, details, created_at)
     values ($1, $2, 'tasks.edit', 'task', $3, '{"changes":[]}', now() + interval '1 minute')`, [k.orgId, actor, id]);
  // Просрочку проверяют через два часа после приёма (настройки по умолчанию).
  const control = 121;

  it('бот дописал адрес — принявший всё равно должен заняться: сигнал поднимается снова', async () => {
    const id = await overdue();
    await edited(id, randomUUID());
    await k.run(control);
    expect((await k.signal('overdue', id)).accepted_by).toBeNull();
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [id]);
  });

  it('правил сам сотрудник — дело движется', async () => {
    const id = await overdue();
    await edited(id, k.ids.chief!);
    await k.run(control);
    expect((await k.signal('overdue', id)).accepted_by).toBe(k.ids.chief);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [id]);
  });
});
