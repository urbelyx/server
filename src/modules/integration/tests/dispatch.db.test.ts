import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { runEscalation } from '../../tasks/index.ts';
import { pushCalls } from '../service/calls.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Распределение задач из звонков, расшифровка темы оператора и «тихие» старые задачи (решения владельца 18.12).
let t: TestDb;
let token: string;
let orgId: string;
const ids: Record<string, string> = {};
const admin = (m: string, p: string, b?: unknown) => t.api.call('admin', m, p, b);
const disp = (m: string, p: string, b?: unknown) => t.api.call('dispatcher', m, p, b);
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const call = (externalId: string, extra: object = {}) => ({
  externalId, receivedAt: at(10), topicCode: 'ЦО', text: 'течь тр.от', address: { text: 'ул. Выдуманная, 1', houseExternalId: 'h1' },
  state: 'transferred', ...extra,
});
let readMin = 5;
const push = (items: object[]) =>
  t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: at(readMin--), items }, token);
const taskOf = async (externalId: string) => {
  const { rows } = await t.admin.query(
    `select t.* from integration.calls c join core.tasks t on t.id = c.task_id where c.org_id = $1 and c.external_id = $2`,
    [orgId, externalId]);
  return rows[0];
};
const hints = [
  { pattern: 'теч[а-я.\\s]*(тр[а-я.]*\\s*)?(от(?![а-я])|от\\.)', label: 'Течь трубы отопления', workTypeId: null as string | null },
  { pattern: 'гвс', label: 'Горячая вода', workTypeId: null as string | null },
  { pattern: 'пожар|дым', label: 'Пожар или задымление', workTypeId: null },
];

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест распределения');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  const svc = async (title: string, isDefault = false) =>
    (await admin('POST', '/services', { title, deliveryMode: 'via_master', isDefault })).body.id as string;
  ids.disp = await svc('Диспетчерская', true);
  ids.zheu1 = await svc('ЖЭУ-1');
  ids.zheu2 = await svc('ЖЭУ-2');
  ids.avar = await svc('Аварийная');
  ids.heat = (await admin('POST', '/work-types', { code: 'heat', title: 'Отопление', dueMinutes: 4320 })).body.id;
  ids.gvs = (await admin('POST', '/work-types', { code: 'gvs', title: 'ГВС', dueMinutes: 4320 })).body.id;
  hints[1]!.workTypeId = ids.gvs ?? null;
  const houses = [
    { externalId: 'h1', address: { text: 'ул. Выдуманная, 1' }, active: true },
    { externalId: 'h2', address: { text: 'ул. Выдуманная, 2' }, active: true },
    { externalId: 'h3', address: { text: 'ул. Выдуманная, 3' }, active: true },
    { externalId: 'h4', address: { text: 'ул. Выдуманная, 4' }, active: true },
    { externalId: 'h5', address: { text: 'ул. Выдуманная, 5' }, active: true },
    { externalId: 'h6', address: { text: 'ул. Выдуманная, 6' }, active: true },
    { externalId: 'h7', address: { text: 'ул. Выдуманная, 7' }, active: true },
  ];
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: at(60), items: houses }, token);
  const { rows } = await t.admin.query(
    `select external_id, house_id from core.house_links where org_id = $1 order by external_id`, [orgId]);
  ids.h1 = rows[0].house_id;
  ids.h2 = rows[1].house_id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('участки домов и правила расшифровки', () => {
  it('распределение домов по участкам: замена целиком, неизвестный дом — ошибка', async () => {
    const items = [{ houseId: ids.h1, serviceId: ids.zheu1 }];
    expect((await admin('PUT', '/houses/services', { items })).body.items).toEqual(items);
    const bad = { items: [{ houseId: '00000000-0000-4000-8000-000000000000', serviceId: ids.zheu1 }] };
    expect((await admin('PUT', '/houses/services', bad)).status).toBe(400);
    expect((await admin('GET', '/houses/services')).body.items).toEqual(items);
  });

  it('правила: образец с ошибкой отклоняется; проверка на текстах ничего не меняет', async () => {
    const broken = { items: [{ pattern: '(', label: 'x' }] };
    expect((await admin('PUT', '/integration/topic-hints', broken)).status).toBe(400);
    expect((await admin('PUT', '/integration/topic-hints', { items: hints })).status).toBe(200);
    const r = await admin('POST', '/integration/topic-hints/check', {
      items: [{ text: 'Течь тр.от.', workTypeId: ids.heat }, { text: 'нет гвс', workTypeId: ids.heat }, { text: 'в ванной' }],
    });
    expect(r.body.items.map((x: { label: string | null }) => x.label)).toEqual(['Течь трубы отопления', null, null]);
  });
});

describe.skipIf(!url)('задачи из новых звонков', () => {
  beforeAll(async () => {
    if (!url) return;
    await admin('PUT', '/integration/topic-codes', {
      items: [{ connector: 'accounting', topicCode: 'ЦО', workTypeId: ids.heat }, { connector: 'accounting', topicCode: 'ГВС', workTypeId: ids.gvs }],
    });
    await admin('PUT', '/integration/route-codes', {
      items: [
        { connector: 'accounting', routedTo: 'Аварийная', serviceId: ids.avar, priority: true },
        { connector: 'accounting', routedTo: 'ЖЭУ-2', serviceId: ids.zheu2 },
      ],
    });
  });

  it('служба: передача с приоритетом → участок дома → передача → диспетчер', async () => {
    await push([
      call('p1', { routedTo: 'Аварийная' }), call('p2', { routedTo: 'ЖЭУ-2' }),
      call('p3', { routedTo: 'ЖЭУ-2', address: { text: 'ул. Выдуманная, 2', houseExternalId: 'h2' } }),
      call('p4', { address: { text: 'ул. Несуществующая, 9' } }),
    ]);
    expect((await taskOf('p1')).service_id).toBe(ids.avar);
    expect((await taskOf('p2')).service_id).toBe(ids.zheu1);
    expect((await taskOf('p3')).service_id).toBe(ids.zheu2);
    expect(await taskOf('p4')).toMatchObject({ service_id: ids.disp, needs_attention: true, attention_reason: 'no_area' });
    expect(await taskOf('p2')).toMatchObject({ needs_attention: false });
  });

  it('уточнение в заголовке, текст оператора сохранён; неоднозначное — без уточнения', async () => {
    await push([call('h1'), call('h2', { text: 'нет гвс' })]);
    expect(await taskOf('h1')).toMatchObject({ title: 'Отопление: Течь трубы отопления', description: 'течь тр.от' });
    expect(await taskOf('h2')).toMatchObject({ title: 'Отопление', description: 'нет гвс' });
  });
});

const old = (n: number) => at(30 * 24 * 60 - n);

/** Служба с доставкой сразу дежурному, диспетчер и три старых обращения по одному дому (стали «возможной аварией»). */
async function seedOld() {
    // Служба с доставкой сразу дежурному — чтобы проверка «без доставки» что-то значила.
  ids.duty = (await admin('POST', '/services', { title: 'Дежурные', deliveryMode: 'on_duty' })).body.id;
  const w = (await admin('POST', '/people', { name: 'Тест Дежурный', roles: ['worker'], memberships: [{ serviceId: ids.duty, position: 'worker' }] })).body.id;
  const hour = 3600_000;
  const shift = { personId: w, startsAt: new Date(Date.now() - hour).toISOString(), endsAt: new Date(Date.now() + 48 * hour).toISOString() };
  await admin('POST', `/services/${ids.duty}/duty`, shift);
  ids.worker = w;
  const d = (await admin('POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'], memberships: [] })).body.id;
  await t.api.enroll('admin', d, 'dispatcher');
  await admin('PUT', '/integration/route-codes', {
    items: [{ connector: 'accounting', routedTo: 'Дежурные', serviceId: ids.duty, priority: true }],
  });
  // Три старых обращения по одному дому за 10 минут — при приёме они стали «возможной аварией».
  const house = { address: { text: 'ул. Выдуманная, 2', houseExternalId: 'h2' }, routedTo: 'Дежурные', topicCode: 'Кровля' };
  await push([call('o1', { ...house, receivedAt: old(0) }), call('o2', { ...house, receivedAt: old(5) }),
    call('o3', { ...house, receivedAt: old(10) }), call('f1', { ...house, receivedAt: at(5) })]);
  ids.roof = (await admin('POST', '/work-types', { code: 'roof', title: 'Кровля', dueMinutes: 60 })).body.id;
}

describe.skipIf(!url)('переразбор старых задач', () => {
  beforeAll(async () => {
    if (url) await seedOld();
  });

  it('quietBefore без applyToOpen — ошибка, словарь не меняется', async () => {
    const items = [{ connector: 'accounting', topicCode: 'Кровля', workTypeId: ids.roof }];
    expect((await admin('PUT', `/integration/topic-codes?quietBefore=${encodeURIComponent(at(60))}`, { items })).status).toBe(400);
  });

  it('старые — «тихие»: не доставлены, не подняты, не в аварии; свежая — дежурному', async () => {
    expect((await taskOf('o1')).emergency_group).not.toBeNull();
    const items = [{ connector: 'accounting', topicCode: 'Кровля', workTypeId: ids.roof }];
    const r = await admin('PUT', `/integration/topic-codes?applyToOpen=true&quietBefore=${encodeURIComponent(at(60))}`, { items });
    expect(r.body.applied).toBe(4);
    await runEscalation(t.appPool, new Date(Date.now() + 10 * 60 * 60_000));
    for (const id of ['o1', 'o2', 'o3']) {
      expect(await taskOf(id)).toMatchObject({
        quiet: true, work_type_id: ids.roof, service_id: ids.duty, status: 'new', assignee_id: null,
        escalation_level: 0, emergency_group: null, needs_attention: false,
      });
    }
    const emergency = (await disp('GET', '/tasks?emergency=true')).body.items.map((x: { id: string }) => x.id);
    expect(emergency).not.toContain((await taskOf('o1')).id);
    const fresh = await taskOf('f1');
    expect(fresh).toMatchObject({ quiet: false, status: 'assigned', assignee_id: ids.worker });
    const { rows } = await t.admin.query(
      `select count(*)::int as n from audit.journal where org_id = $1 and action = 'tasks.escalated' and object_id = any($2)`,
      [orgId, [(await taskOf('o1')).id, (await taskOf('o2')).id, (await taskOf('o3')).id]]);
    expect(rows[0].n).toBe(0);
  });

  it('ручное «указать вид работ» у тихой задачи оставляет её тихой', async () => {
    const id = (await taskOf('o1')).id;
    expect((await disp('POST', `/tasks/${id}/classify`, { workTypeId: ids.heat, serviceId: ids.duty })).status).toBe(200);
    expect(await taskOf('o1')).toMatchObject({ quiet: true, status: 'new', assignee_id: null, work_type_id: ids.heat });
  });

  it('повторная присылка старого звонка задачу тихой оставляет', async () => {
    await push([call('o2', { address: { text: 'ул. Выдуманная, 2', houseExternalId: 'h2' }, routedTo: 'Дежурные', topicCode: 'Кровля', receivedAt: old(5), state: 'dispatcher_closed' })]);
    expect(await taskOf('o2')).toMatchObject({ quiet: true, external_state: 'dispatcher_closed', escalation_level: 0 });
  });
});

describe.skipIf(!url)('группа аварии после переразбора', () => {
  it('если после тихих в группе меньше порога — группа снимается и со свежих', async () => {
    // Отдельный дом: на первых двух уже есть обращения из прошлых проверок.
    const h = { address: { text: 'ул. Выдуманная, 3', houseExternalId: 'h3' }, topicCode: 'Аварийные' };
    await push([call('g1', { ...h, receivedAt: at(9) }), call('g2', { ...h, receivedAt: at(7) }), call('g3', { ...h, receivedAt: at(4) })]);
    expect((await taskOf('g3')).emergency_group).not.toBeNull();
    const wt = (await admin('POST', '/work-types', { code: 'avar', title: 'Аварийные работы', dueMinutes: 4320 })).body.id;
    const items = [{ connector: 'accounting', topicCode: 'Аварийные', workTypeId: wt }];
    await admin('PUT', `/integration/topic-codes?applyToOpen=true&quietBefore=${encodeURIComponent(at(5))}`, { items });
    await runEscalation(t.appPool);
    expect(await taskOf('g2')).toMatchObject({ quiet: true, emergency_group: null });
    expect(await taskOf('g3')).toMatchObject({ quiet: false, emergency_group: null, escalation_level: 0 });
  });
});

// Вторая проверка Codex 18.12: гонка «возможной аварии» с переразбором и повтор обращения в одной пачке.
describe.skipIf(!url)('одновременные изменения', () => {
  it('звонок не поднимает аварию, если соседние задачи стали тихими, пока он ждал', async () => {
    const h = { address: { text: 'ул. Выдуманная, 4', houseExternalId: 'h4' }, topicCode: 'Без словаря' };
    await push([call('r1', { ...h, receivedAt: at(3) }), call('r2', { ...h, receivedAt: at(2) })]);
    const other = await t.admin.connect();
    try {
      await other.query('begin');
      await other.query(`update core.tasks set quiet = true where id = any($1::uuid[])`, [[(await taskOf('r1')).id, (await taskOf('r2')).id]]);
      const pending = push([call('r3', { ...h, receivedAt: at(1) })]);
      await new Promise((r) => setTimeout(r, 300));
      await other.query('commit');
      expect((await pending).status).toBe(200);
    } finally {
      other.release();
    }
    expect(await taskOf('r3')).toMatchObject({ emergency_group: null, escalation_level: 0 });
    const { rows } = await t.admin.query(
      `select count(*)::int as n from audit.journal where org_id = $1 and action = 'tasks.possible_emergency' and object_id = $2`,
      [orgId, (await taskOf('r3')).id]);
    expect(rows[0].n).toBe(0);
  });

  it('три звонка по дому одновременно — одна группа на все три', async () => {
    const h = { address: { text: 'ул. Выдуманная, 5', houseExternalId: 'h5' }, topicCode: 'Без словаря' };
    const rs = await Promise.all(['s1', 's2', 's3'].map((id, i) => push([call(id, { ...h, receivedAt: at(3 - i) })])));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    const groups = await Promise.all(['s1', 's2', 's3'].map(async (id) => (await taskOf(id)).emergency_group));
    expect(groups[0]).not.toBeNull();
    expect(new Set(groups).size).toBe(1);
  });

});

describe.skipIf(!url)('приём звонков и переразбор вместе', () => {
  it('переразбор ждёт открытую пачку звонков, а не встаёт с ней во взаимную блокировку', async () => {
    const topic = 'Блок';
    const first = { address: { text: 'ул. Выдуманная, 6', houseExternalId: 'h6' }, topicCode: topic };
    const old = [call('b1', { ...first, receivedAt: at(50) }), call('b2', { ...first, address: { text: 'ул. Выдуманная, 7', houseExternalId: 'h7' }, receivedAt: at(49) })];
    await push(old);
    const meta = { connector: 'accounting', readAt: at(-60) }; // новее всех прошлых пачек теста
    const { rows: [actor] } = await t.admin.query(`select id from core.people where org_id = $1 limit 1`, [orgId]);
    const batch = await t.appPool.connect();
    try {
      await batch.query('begin');
      await batch.query(`select set_config('app.org_id', $1, true)`, [orgId]);
      // Пачка уже обновила задачу второго дома и держит её строку…
      await pushCalls(batch, orgId, actor.id, { ...meta, items: [{ ...old[1], state: 'dispatcher_closed' }] });
      const items = [...(await admin('GET', '/integration/topic-codes')).body.items, { connector: 'accounting', topicCode: topic, workTypeId: ids.heat }];
      const apply = admin('PUT', '/integration/topic-codes?applyToOpen=true', { items });
      await new Promise((r) => setTimeout(r, 300));
      // …и теперь проверяет аварию по первому дому, который переразбор занял бы раньше.
      await pushCalls(batch, orgId, actor.id, { ...meta, items: [call('b3', { ...first, receivedAt: at(1) })] });
      await batch.query('commit');
      expect((await apply).status).toBe(200);
    } finally {
      batch.release();
    }
    expect((await taskOf('b1')).work_type_id).toBe(ids.heat);
  });

  it('повтор обращения в одной пачке: уточнение берётся из своей записи', async () => {
    await push([call('d0')]);
    const r = await push([call('d1'), call('d1', { text: 'нет гвс' })]);
    expect(r.status).toBe(200);
    expect((await taskOf('d0')).title).toContain('Течь трубы отопления');
    expect((await taskOf('d1')).title).toBe((await taskOf('d0')).title);
  });
});
