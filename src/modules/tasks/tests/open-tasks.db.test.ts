// Взять самому после подбора и краткий вид до принятия (решения владельца 23.12, замечание ревью 4). Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { visible } from '../../../testing/visible.ts';

const k = new Kit(['w1', 'w2', 'w3']);
const H = 3_600_000;
interface Open { taskId: string; version: number; title: string; detail: string | null; address: string | null; urgency: string; categories: string[] }
const open = async (who: string) => (await k.call(who, 'GET', '/me/offers')).body.open as Open[];
const sees = async (who: string, id: string) => (await open(who)).some((t) => t.taskId === id);
const take = (who: string, id: string, expectedVersion?: number) => k.call(who, 'POST', `/tasks/${id}/take`, expectedVersion ? { expectedVersion } : undefined);
const early = (id: string) => k.t.admin.query(`update core.task_dispatch set started_at = started_at - interval '11 minutes' where task_id = $1`, [id]);
const SECRET = /Секретн|Иванова|кв\. 5|1234|Скрытая/;
const PRIVATE = { title: 'Иванова просит', description: 'Секретный текст', applicantPhone: '+70000001234', address: { text: 'Скрытая 1, позвонить', premise: 'кв. 5' } };

beforeAll(async () => {
  if (!url) return;
  await k.start('Тест взять самому');
  for (const w of k.names) await k.shift(w, -1, 10);
  await k.person('late', ['worker'], 'worker', ['plumber']);
  await k.person('elec', ['worker'], 'worker', ['electrician']);
  await k.shift('elec', -1, 10);
}, 60_000);
afterEach(async () => {
  if (!url) return;
  await k.clear();
  // Прежние заявки остаются у взявших и нашлись бы поиском.
  await k.t.admin.query(`update core.tasks set assignee_id = null where org_id = $1`, [k.orgId]);
  await k.t.admin.query(`delete from core.duty_shifts where person_id = $1`, [k.ids.late]);
  await k.t.admin.query(`delete from core.absences where org_id = $1`, [k.orgId]);
  await k.call('chief', 'PUT', `/people/${k.ids.late}/availability`, { availability: 'available' });
});
afterAll(async () => k.t?.close());

/** Подбор прошёл, никто не принял; late в нём не участвовал — вышел на смену позже. */
async function unanswered(f: object = {}) {
  const x = await k.task(f);
  await k.run(5.1);
  await k.run(10.1);
  expect((await k.get(x.id)).dispatch).toMatchObject({ state: 'alerted', reason: 'not_accepted' });
  return x;
}

describe.skipIf(!url)('после десяти минут без принятия', () => {
  it('подходящий на смене видит кратко и берёт; до этого — нельзя', async () => {
    await k.shift('late', -1, 0.5); // до конца смены полчаса: подбор не предлагает, но взять самому можно
    const x = await k.task();
    expect(await sees('late', x.id)).toBe(false);
    expect(await take('late', x.id)).toMatchObject({ status: 409, body: { code: 'offers_active' } });
    await k.run(10.1);
    expect(await sees('late', x.id)).toBe(true);
    expect(await take('late', x.id)).toMatchObject({ status: 200, body: { assigneeId: k.ids.late, address: { premise: 'кв. 5' } } });
    expect(await k.pending(x.id)).toEqual([]);
  });

  const bars: [string, string, () => Promise<unknown>][] = [
    ['не на смене', 'off_shift', async () => undefined],
    ['в отпуске', 'unavailable', async () => {
      await k.shift('late', -1, 8);
      await k.call('admin', 'POST', '/absences', { personId: k.ids.late, kind: 'vacation', startsAt: new Date(Date.now() - H).toISOString(), endsAt: new Date(Date.now() + 24 * H).toISOString() });
    }],
    ['не на связи', 'unavailable', async () => {
      await k.shift('late', -1, 8);
      await k.call('chief', 'PUT', `/people/${k.ids.late}/availability`, { availability: 'offline' });
    }],
  ];
  it.each(bars)('%s — не видит и взять не может', async (_name, code, prepare) => {
    const x = await unanswered();
    await prepare();
    expect(await sees('late', x.id)).toBe(false);
    expect(await take('late', x.id)).toMatchObject({ status: 409, body: { code } });
  });

});

describe.skipIf(!url)('кому взять нельзя', () => {
  it('другая специальность, чужая служба и отказавшийся — не могут; начальник вправе', async () => {
    const x = await k.task();
    const [a] = await k.pending(x.id);
    await k.decline(a!, x.id);
    await k.run(10.1);
    expect(await sees('elec', x.id)).toBe(false);
    expect(await take('elec', x.id)).toMatchObject({ status: 409, body: { code: 'not_qualified' } });
    expect(await sees(a!, x.id)).toBe(false);
    expect(await take(a!, x.id)).toMatchObject({ status: 409, body: { code: 'offer_declined' } });
    const id = (await k.call('admin', 'POST', '/people', { name: 'Тест чужой', roles: ['worker'], memberships: [] })).body.id;
    await k.t.api.enroll('admin', id, 'stranger');
    expect((await take('stranger', x.id)).status).toBe(404);
    expect((await k.call('chief', 'POST', `/tasks/${x.id}/assign`, { assigneeId: k.ids[a!] })).status).toBe(200);
  });

  it('отказались все — решает человек, в том числе когда последний отказался уже после сигнала', async () => {
    const x = await unanswered();
    for (const w of k.names) await k.decline(w, x.id);
    expect(await k.get(x.id)).toMatchObject({ attentionReason: 'all_declined', dispatch: { state: 'alerted', reason: 'all_declined' } });
    await k.shift('late', -1, 8);
    expect(await sees('late', x.id)).toBe(false);
    expect(await take('late', x.id)).toMatchObject({ status: 409, body: { code: 'manual_only' } });
  });

  it('специальность не указана — только человек; подходящих не было — через десять минут может вышедший', async () => {
    const plain = await k.task({ workTypeId: await k.work({ code: 'nospec' }) });
    await early(plain.id);
    expect(await take('w1', plain.id)).toMatchObject({ status: 409, body: { code: 'manual_only' } });
    const wt = await k.work({ code: 'gasman', specialties: ['welder'] });
    const x = await k.task({ workTypeId: wt });
    expect(x.dispatch).toMatchObject({ state: 'manual', reason: 'no_candidates' });
    await k.call('admin', 'PUT', `/people/${k.ids.elec}/specialties`, { specialties: ['electrician', 'welder'] });
    expect(await take('elec', x.id)).toMatchObject({ status: 409, body: { code: 'too_early' } });
    await early(x.id);
    expect(await sees('elec', x.id)).toBe(true);
    expect((await take('elec', x.id)).status).toBe(200);
    await k.call('admin', 'PUT', `/people/${k.ids.elec}/specialties`, { specialties: ['electrician'] });
  });

});

describe.skipIf(!url)('взятие и одновременные действия', () => {
  it('берут двое, берут и принимают одновременно — исполнитель один', async () => {
    await k.shift('late', -1, 8);
    for (let i = 0; i < 4; i++) {
      const x = await k.task();
      const free = i % 2 ? 'w1' : 'late';
      await k.run(10.1);
      const [offered] = (await k.pending(x.id)).filter((n) => n !== free);
      const res = await Promise.all([take(free, x.id), k.accept(offered!, x.id), take(offered!, x.id)]);
      const who = (await k.get(x.id)).assigneeId;
      expect([k.ids[free], k.ids[offered!]]).toContain(who);
      const won = [k.ids[free], k.ids[offered!], k.ids[offered!]];
      res.forEach((r, n) => expect(r.status === 200 ? won[n] : who).toBe(who));
      expect(res.some((r) => r.status === 200)).toBe(true);
    }
  });

  it('заявку изменили, пока карточка открыта, — взять по старой нельзя', async () => {
    const x = await unanswered();
    await k.shift('late', -1, 8);
    const card = (await open('late')).find((t) => t.taskId === x.id)!;
    await k.call('disp', 'PATCH', `/tasks/${x.id}`, { address: { text: 'ул. Другая, 3' } });
    expect(await take('late', x.id, card.version)).toMatchObject({ status: 409, body: { code: 'stale_version' } });
    expect(await sees('late', x.id)).toBe(false);
  });
});

async function closed(who: string, id: string, number: number) {
  for (const part of ['', '/notes', '/history', '/photos', '/reports', `/photos/${randomUUID()}`]) expect([part, (await k.call(who, 'GET', `/tasks/${id}${part}`)).status]).toEqual([part, 404]);
  // Поиск по закрытому: ни строки, ни числа найденного — иначе квартиру или телефон можно подобрать.
  for (const q of ['0000001234', '1234', 'кв. 5', 'Скрытая', 'Иванова', String(number)]) {
    for (const list of ['/tasks?', '/tasks?available=true&']) {
      expect((await k.call(who, 'GET', `${list}q=${encodeURIComponent(q)}`)).body).toMatchObject({ items: [], total: 0 });
    }
  }
  for (const path of ['/me/offers', '/tasks', '/tasks/counts', '/signals?scope=all', '/task-reports?mine=true']) {
    expect(visible((await k.call(who, 'GET', path)).body)).not.toMatch(SECRET);
  }
  expect((await k.call(who, 'POST', `/tasks/${id}/start`)).status).toBe(404);
}

describe.skipIf(!url)('данные жителя до принятия закрыты при любом порядке доставки', () => {
  it('подбор идёт и подбор закончился', async () => {
    const x = await k.task(PRIVATE);
    const [a] = await k.pending(x.id);
    await closed(a!, x.id, x.number);
    await k.run(10.1);
    await closed(a!, x.id, x.number);
    await k.shift('late', -1, 8);
    expect(await sees('late', x.id)).toBe(true);
    await closed('late', x.id, x.number);
  });

  it.each(['manual', 'via_master', 'off'])('раздачи нет (%s): очередь службы краткая, после взятия карточка открыта, после переназначения закрыта', async (mode) => {
    let serviceId = k.ids.svc!;
    if (mode === 'off') await k.call('admin', 'PATCH', '/settings', { taskOffers: false });
    else {
      serviceId = (await k.call('admin', 'POST', '/services', { title: `Служба ${mode}`, deliveryMode: mode })).body.id;
      for (const w of ['w1', 'w2']) {
        await k.t.admin.query(`insert into core.service_members (org_id, person_id, service_id, position) values ($1, $2, $3, 'worker')`, [k.orgId, k.ids[w], serviceId]);
      }
    }
    // При выключенной раздаче служба «по дежурству» назначает сразу: чтобы заявка осталась в очереди, смен не должно быть.
    const shifts = mode === 'off' ? (await k.t.admin.query(`update core.duty_shifts set ends_at = now() - interval '1 minute' where org_id = $1 returning id`, [k.orgId])).rows : [];
    const x = await k.task({ ...PRIVATE, serviceId }, false);
    expect(x).toMatchObject({ status: 'new', assigneeId: null, dispatch: null });
    await closed('w1', x.id, x.number);
    const card = (await open('w1')).find((t) => t.taskId === x.id)!;
    expect(card).toMatchObject({ title: 'Течь', detail: null, address: null, urgency: 'normal', categories: ['Сантехник'] });
    expect((await take('w1', x.id, card.version)).body).toMatchObject({ applicantPhone: '+70000001234', address: { premise: 'кв. 5' }, description: 'Секретный текст' });
    await k.call('disp', 'POST', `/tasks/${x.id}/assign`, { assigneeId: k.ids.w2 });
    await closed('w1', x.id, x.number);
    expect((await k.call('w2', 'GET', `/tasks/${x.id}`)).body.applicantPhone).toBe('+70000001234');
    if (shifts.length) await k.t.admin.query(`update core.duty_shifts set ends_at = now() + interval '10 hours' where id = any($1)`, [shifts.map((s) => s.id)]);
    await k.call('admin', 'PATCH', '/settings', { taskOffers: true });
  });

});

describe.skipIf(!url)('краткий вид', () => {
  it('уточнение — только дословная метка справочника; начальник и диспетчер видят всё', async () => {
    await k.t.admin.query(`insert into integration.topic_hints (org_id, position, pattern, label) values ($1, 0, 'стояк', 'Протекает стояк')`, [k.orgId]);
    const good = await k.task({ title: 'Течь: Протекает стояк' });
    const bad = await k.task({ title: 'Течь: Протекает стояк у Ивановой' });
    const items = (await k.call('w1', 'GET', '/me/offers')).body.items.concat((await k.call('w2', 'GET', '/me/offers')).body.items, (await k.call('w3', 'GET', '/me/offers')).body.items);
    const detail = (id: string) => items.find((o: { taskId: string }) => o.taskId === id).detail;
    expect([detail(good.id), detail(bad.id)]).toEqual(['Протекает стояк', null]);
    for (const who of ['chief', 'disp']) expect((await k.call(who, 'GET', `/tasks/${good.id}`)).body.address.premise).toBe('кв. 5');
  });
});
