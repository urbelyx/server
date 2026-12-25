// Сценарии третьего ревью Codex (24.12.2026): опасность назвали снова, карточка устарела. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест третье ревью');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

let houses = 800;
const house = async () =>
  (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }])).rows[0].id as string;
const call = async (text: string) => k.phoneCall(text, k.ids.wt!, await house());
const edit = async (id: string, description: string) => expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { description })).status).toBe(200);
const signal = (id: string) => k.signal('emergency', id);

describe.skipIf(!url)('третье ревью Codex', () => {
  it.each(['dismiss', 'resolve'])('[3-A10] решение без dangersVersion после новой опасности: %s отклонено, сигнал жив', async (how) => {
    const id = await call('Прорвало трубу, хлещет кипяток');
    await k.run();
    const old = await k.card(id);
    await edit(id, 'Прорвало трубу, хлещет кипяток. Пахнет газом');
    expect((await k.card(id)).dangersVersion).not.toEqual(old.dangersVersion);
    const basis = 'Проверили на месте';
    for (const [body, status] of [[{ basis }, 400], [undefined, 400], [{ dangersVersion: null, basis }, 409], [{ dangersVersion: old.dangersVersion, basis }, 409]] as const) {
      expect((await k.call('duty', 'POST', `/signals/${old.id}/${how}`, body)).status).toBe(status);
    }
    await k.run();
    expect((await signal(id)).ended_at).toBeNull();
  });

  it('[3-A2] устранили, диспетчер вписал газ снова: сигнал, и работу не принять', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    expect((await k.end(id)).status).toBe(200);
    await edit(id, 'Пахнет газом. После ремонта снова сильно пахнет газом в подъезде');
    await k.run();
    expect((await signal(id)).ended_at).toBeNull();
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await k.call('worker', 'POST', `/tasks/${id}/complete`, {});
    expect((await k.call('chief', 'POST', `/tasks/${id}/confirm`, {})).body.code).toBe('emergency_active');
  });

  it('[3-A1] о том же газе сказали ещё раз — по прежней карточке не закончить', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    const old = await k.card(id);
    await edit(id, 'Пахнет газом. Теперь пахнет газом и в соседней квартире');
    expect((await k.call('duty', 'POST', `/signals/${old.id}/resolve`, { dangersVersion: old.dangersVersion, basis: 'Проверили на месте' })).status).toBe(409);
  });
});
