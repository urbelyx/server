// Несколько опасностей в одном сигнале, лишние заявки, слова исполнителя. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест несколько опасностей');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

let houses = 900;
const house = async () =>
  (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }])).rows[0].id as string;
const call = async (text: string, houseId?: string) => k.phoneCall(text, k.ids.wt!, houseId ?? (await house()));
const post = (who: string, path: string, body: object = {}) => k.call(who, 'POST', path, body);
const get = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;
const kinds = async (id: string) => (await k.card(id)).dangers.map((d: { kind: string }) => d.kind);
const live = async (id: string) => { await k.run(); return (await k.card(id))?.state !== 'ended' && Boolean(await k.card(id)); };
const cancel = async (id: string) => { const r = await post('duty', `/tasks/${id}/cancel`, { reason: 'Дубль' }); return r.body.code ?? r.status; };
const TWO = 'Прорвало трубу, хлещет кипяток. Пахнет газом';

describe.skipIf(!url)('несколько опасностей', () => {
  it('[3-D3] на карточке все; без выбора — отказ; закончили одну — сигнал держится об остальной; по ней тоже — закончен', async () => {
    const id = await call(TWO);
    await k.run();
    const c = await k.card(id);
    expect(await kinds(id)).toEqual(['gas', 'burst']);
    expect((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis: 'Проверили на месте' })).body.code).toBe('choose_dangers');
    const part = await k.end(id, 'resolve', { kinds: ['gas'] });
    expect(part.body).toMatchObject({ id: c.id, state: 'open', dangers: [{ kind: 'burst' }] });
    expect((await get(id)).hazard).toBe('burst');
    expect((await k.end(id, 'resolve', { dangers: [c.dangers[0].id] })).body.code).toBe('new_danger');
    expect(await cancel(id)).toBe('emergency_active');
    expect((await k.end(id, 'dismiss')).body.state).toBe('ended');
    expect((await get(id)).hazard).toBeNull();
    const actions = (await k.call('duty', 'GET', `/tasks/${id}/history`)).body.items.map((h: { action: string }) => h.action);
    expect(actions).toEqual(expect.arrayContaining(['danger_resolved', 'emergency_dismissed']));
    expect(await live(id)).toBe(false);
  });

  it('[3-D3] устранённую опасность назвали снова — она опять в карточке', async () => {
    const id = await call(TWO);
    await k.run();
    await k.end(id, 'resolve', { kinds: ['gas'] });
    await k.call('duty', 'PATCH', `/tasks/${id}`, { description: `${TWO}. Опять пахнет` });
    expect(await kinds(id)).toEqual(['gas', 'burst']);
  });

  it('[3-D3] группа дома: опасности разных заявок вместе; закончили одну — в её заявках пометки нет, другая держит', async () => {
    const h = await house();
    const ids: string[] = [];
    for (const text of ['Пахнет газом', 'Пахнет газом', TWO.split('.')[0]!, 'Батареи холодные']) ids.push(await call(text, h));
    await k.run();
    expect(await kinds(ids[0]!)).toEqual(['gas', 'gas', 'burst', 'requests']);
    await k.end(ids[0]!, 'dismiss', { kinds: ['gas', 'requests'] });
    expect(await Promise.all(ids.map(async (id) => (await get(id)).hazard))).toEqual([null, null, 'burst', null]);
    expect(await kinds(ids[2]!)).toEqual(['burst']);
    expect(await cancel(ids[0]!)).toBe(200);
    expect(await cancel(ids[2]!)).toBe('emergency_active');
    expect(await live(ids[2]!)).toBe(true);
  });

  it('опасности вместе пришли к подтверждённой аварии только о газе — о прорыве сообщают', async () => {
    const h = await house();
    const gas = await call('Пахнет газом в подвале', h);
    await k.run();
    await post('duty', `/signals/${(await k.card(gas)).id}/confirm`);
    const same = await call('Пахнет газом в подвале', h);
    expect((await get(same)).emergencyConfirmed).toBe(true);
    const both = await call(TWO, h);
    expect((await get(both)).emergencyConfirmed).toBe(false);
    expect((await k.run()).filter((x) => x.endsWith(':emergency'))).toHaveLength(2);
  });
});

describe.skipIf(!url)('лишние заявки аварии', () => {
  it('дубль отменить можно, заявку с другой опасностью и последнюю — нет; сдача соседа не считается открытой', async () => {
    const h = await house();
    const ids: string[] = [];
    for (const text of ['Пахнет газом', 'Пахнет газом', TWO]) ids.push(await call(text, h));
    await k.run();
    expect(await cancel(ids[2]!)).toBe('emergency_active');
    expect(await cancel(ids[0]!)).toBe(200);
    await post('chief', `/tasks/${ids[2]}/assign`, { assigneeId: k.ids.worker });
    await post('worker', `/tasks/${ids[2]}/complete`);
    expect(await cancel(ids[1]!)).toBe('emergency_active');
    expect(await live(ids[1]!)).toBe(true);
  });

  it('[3-D4] отмена и «устранена» одновременно: без зависания, сигнал не остаётся без заявки', async () => {
    for (let i = 0; i < 4; i += 1) {
      const id = await call('Пахнет газом');
      await k.run();
      const [end, gone] = await Promise.all([k.end(id), cancel(id)]);
      expect(end.status).toBe(200);
      expect([200, 'emergency_active']).toContain(gone);
    }
  });
});

describe.skipIf(!url)('слова исполнителя и причины', () => {
  const work = async (text: string) => {
    const id = await call(text);
    await post('chief', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    return id;
  };

  it('запись с опасностью: сигнал, версия заявки прежняя, текста в журнале нет', async () => {
    const id = await work('Капает кран');
    const { version } = await get(id);
    expect((await post('worker', `/tasks/${id}/notes`, { text: 'Сильно пахнет газом на площадке' })).status).toBeLessThan(300);
    expect(await get(id)).toMatchObject({ hazard: 'gas', version });
    expect(await live(id)).toBe(true);
    const j = await k.sql(`select details from audit.journal where object_id = $1 and action = 'tasks.note'`, [id]);
    expect(j.rows[0].details).toEqual({
      noteId: expect.any(String), hazard: 'gas', dangers: ['gas'], dangerKinds: ['gas'], dangerIds: [(await k.card(id)).dangers[0].id],
    });
  });

  it('«запах газа устранён» в отчёте не новая опасность и сигнал не снимает; после решения человека тоже тихо', async () => {
    const id = await work('Пахнет газом');
    await k.run();
    const { dangersVersion } = await k.card(id);
    await post('worker', `/tasks/${id}/complete`, { note: 'Запах газа устранён, заменил кран' });
    expect(await k.card(id)).toMatchObject({ dangersVersion, state: 'open' });
    await k.end(id);
    await post('chief', `/tasks/${id}/return`, { reason: 'Газом не пахнет, но приложите фото' });
    expect(await live(id)).toBe(false);
  });

  it('[3-D2] в отчёте «устранена на 1 этаже, на 3 этаже запах» — новое упоминание: по прежней карточке не закончить', async () => {
    const id = await work('Пахнет газом');
    await k.run();
    const old = await k.card(id);
    await post('worker', `/tasks/${id}/complete`, { note: 'Утечка газа устранена на 1 этаже, на 3 этаже запах' });
    expect((await post('duty', `/signals/${old.id}/resolve`, { dangersVersion: old.dangersVersion, basis: 'Проверили на месте' })).body.code).toBe('new_danger');
  });

  it('причина передачи с опасностью — сигнал', async () => {
    const id = await call('Капает кран');
    expect((await post('chief', `/tasks/${id}/transfer`, { serviceId: k.ids.desk, reason: 'Житель говорит, пахнет газом' })).status).toBe(403);
    expect((await post('duty', `/tasks/${id}/transfer`, { serviceId: k.ids.desk, reason: 'Житель говорит, пахнет газом' })).status).toBe(200);
    expect(await live(id)).toBe(true);
  });
});

describe.skipIf(!url)('опасность в причине закрытия', () => {
  it('[3-A7] причина закрытия сама называет опасность — отказ, заявка открыта; «газом не пахнет» и дубль закрыть не мешают', async () => {
    const gone = {
      resolve: (id: string, note: string) => post('duty', `/tasks/${id}/resolve`, { kind: 'consultation', note }),
      cancel: (id: string, reason: string) => post('duty', `/tasks/${id}/cancel`, { reason }),
    };
    for (const close of Object.values(gone)) {
      const id = await call('Капает кран');
      expect((await close(id, 'Жительница говорит, пахнет газом')).body.code).toBe('emergency_active');
      // Слова отказ не теряет: людей зовём (второй повтор ревью Codex, 28.12). Закрыть можно, когда опасность снял человек.
      expect(await get(id)).toMatchObject({ status: 'new', emergency: true });
      expect((await close(id, 'Газом не пахнет, кран закрыли сами')).body.code).toBe('emergency_active');
      await k.run();
      expect((await k.end(id, 'dismiss')).status).toBe(200);
      expect((await close(id, 'Газом не пахнет, кран закрыли сами')).status).toBe(200);
    }
    const h = await house();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push(await call('Пахнет газом', h));
    await k.run();
    expect((await gone.cancel(ids[0]!, 'Дубль, о том, что пахнет газом, уже есть заявка')).status).toBe(200);
    expect((await gone.cancel(ids[1]!, 'Дубль, но там ещё человек без сознания')).body.code).toBe('emergency_active');
  });
});
