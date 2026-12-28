// Обновление с предыдущей версии ядра, возврат на неё и повторное обновление: действующие аварии не теряются, снятые не оживают
// (решения владельца 24.12.2026). Предыдущую версию изображает asFormer; настоящую проверяли отдельно. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { adoptNow, asFormer } from '../../../testing/former.ts';
import { openFormerly } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест обновление');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

const BOTH = ['chief:emergency', 'duty:emergency'];
const before = <T>(act: () => Promise<T>) => asFormer(k.t, k.orgId, act);
const update = () => adoptNow(k.t, k.orgId);
const accept = async (id: string) => expect((await k.call('duty', 'POST', `/signals/${(await k.card(id)).id}/accept`, {})).status).toBe(200);
const kinds = async (id: string) => ((await k.card(id)).dangers as { kind: string }[]).map((d) => d.kind);
const states = async (id: string) => ((await k.dangers(id)) as { kind: string; state: string }[]).map((d) => `${d.kind} ${d.state}`);
const all = async () => JSON.stringify((await k.sql(
  `select d.*, r.id as report, r.task_id, r.first_at, r.last_at as said, r.left_at from core.dangers d join core.danger_reports r on r.danger_id = d.id
   where d.org_id = $1 order by d.id, r.id`, [k.orgId])).rows);

describe.skipIf(!url)('обновление: идущее переходит как есть', () => {
  it('[4-T1] тот же сигнал, тот же принявший, прежнее время; никого не зовут второй раз; перезапуск ничего не меняет', async () => {
    const h = await k.home();
    const id = await before(async () => {
      const taskId = await h.call('Пахнет газом. Прорвало трубу, хлещет кипяток');
      expect(await k.emergencies()).toEqual(BOTH);
      await accept(taskId);
      return taskId;
    });
    const was = (await k.sql(`select id, accepted_by, accepted_at from core.signals where task_id = $1`, [id])).rows;
    await update();
    expect(await k.emergencies(0)).toEqual([]);
    expect((await k.sql(`select id, accepted_by, accepted_at from core.signals where task_id = $1`, [id])).rows).toEqual(was);
    expect(await kinds(id)).toEqual(['gas', 'burst']);
    const [gas] = await k.dangers(id);
    expect(Math.abs(Date.parse(gas.foundAt) - Date.parse((await k.task(id)).createdAt))).toBeLessThan(2000);
    const now = await all();
    await update();
    await update();
    expect(await all()).toBe(now);
    await h.done();
  });

  it('[4-T2] о чём прежняя версия сообщить не успела, о том позовут сразу', async () => {
    const h = await k.home();
    const id = await before(() => h.call('Пахнет газом'));
    await update();
    expect(await k.emergencies()).toEqual(BOTH);
    expect(await kinds(id)).toEqual(['gas']);
    await h.done();
  });

  it('[4-T3] одну из двух опасностей сняли до обновления — переходит только вторая; «много обращений по дому» — одной записью', async () => {
    const [h, crowd] = [await k.home(), await k.home('ул. Выдуманная, 78')];
    const { id, many } = await before(async () => {
      const taskId = await h.call('Пахнет газом. Прорвало трубу, хлещет кипяток');
      const list = [await crowd.call('Нет отопления'), await crowd.call('Нет отопления'), await crowd.call('Нет отопления')];
      await k.run();
      expect((await k.end(taskId, 'resolve', { kinds: ['gas'] })).status).toBe(200);
      return { id: taskId, many: list };
    });
    await update();
    await k.run();
    expect(await kinds(id)).toEqual(['burst']);
    for (const taskId of many) expect(await kinds(taskId)).toEqual(['requests']);
    const { rowCount } = await k.sql(`select distinct danger_id from core.danger_reports where task_id = any($1)`, [many]);
    expect(rowCount).toBe(1);
    await h.done();
    await crowd.done();
  });
});

describe.skipIf(!url)('возврат на прежнюю версию и повторное обновление', () => {
  it('[4-T4] снятое прежней версией не оживает: известно кто и когда, основание говорит, что его там не спрашивали', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом');
    await k.run();
    await before(async () => expect((await k.end(id)).body.state).toBe('ended'));
    expect(await states(id)).toEqual(['gas active']);
    await update();
    expect(await k.emergencies()).toEqual([]);
    const [gas] = await k.dangers(id);
    expect(gas).toMatchObject({ state: 'resolved', endedBy: { id: k.ids.duty }, basis: 'Решили в прежней версии программы: основание там не спрашивали' });
    await update();
    expect(await k.emergencies(20)).toEqual([]);
    await h.done();
  });

  it('[4-T5] прежняя версия сняла один вид из двух — второй идёт дальше; отменённая там заявка ничего не держит', async () => {
    const [h, other] = [await k.home(), await k.home('ул. Выдуманная, 79')];
    const id = await h.call('Пахнет газом. Прорвало трубу, хлещет кипяток');
    const [left, dropped] = [await other.call('Пахнет газом'), await other.call('Пахнет газом')];
    await k.run();
    await before(async () => {
      expect((await k.end(id, 'resolve', { kinds: ['burst'] })).status).toBe(200);
      await k.sql(`update core.tasks set status = 'cancelled' where id = $1`, [dropped]);
    });
    await update();
    expect(await k.emergencies()).toEqual([]);
    expect(await states(id)).toEqual(['gas active', 'burst resolved']);
    expect(await kinds(left)).toEqual(['gas']);
    expect(await states(dropped)).not.toContain('gas active');
    await h.done();
    await other.done();
  });
});

describe.skipIf(!url)('возврат: новое при прежней версии и её взгляд на снятое', () => {
  it('[4-T6] появившееся при прежней версии после снятия этой — новая опасность: снятая остаётся в истории', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом');
    await k.run();
    expect((await k.end(id)).body.state).toBe('ended');
    await before(async () => {
      expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Пахнет газом. Опять пахнет газом у лифта' })).status).toBe(200);
      expect(await k.emergencies()).toEqual(BOTH);
    });
    await update();
    expect(await k.emergencies()).toEqual([]);
    expect(await states(id)).toEqual(['gas active', 'gas resolved']);
    expect(await kinds(id)).toEqual(['gas']);
    await h.done();
  });

  it('[4-T7] снятое этой версией прежнее ядро по журналу тоже считает снятым — и по видам, и целиком', async () => {
    const h = await k.home();
    const id = await h.call('Пахнет газом. Прорвало трубу, хлещет кипяток');
    await k.run();
    const open = async () => (await openFormerly(k.t.admin, [id])).get(id);
    expect(await open()).toEqual(['gas', 'burst']);
    expect((await k.end(id, 'resolve', { kinds: ['gas'] })).status).toBe(200);
    expect(await open()).toEqual(['burst']);
    expect((await k.end(id)).body.state).toBe('ended');
    expect(await open()).toEqual([]);
    await h.done();
  });
});
