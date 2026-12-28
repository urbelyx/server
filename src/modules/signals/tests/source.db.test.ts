// Запись СТЭК читают снова и снова, а оператор её правит: повтор не тревога, новая опасность в тексте — тревога один раз. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
let agent = '';
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест правка записи');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.shift('duty', -60, 600);
  agent = (await issueAgentKey(k.t.appPool, k.orgId, 'агент')).token;
});
afterAll(async () => k?.close());

const receivedAt = new Date(Date.now() - 60_000).toISOString();
let read = 0;
/** Агент прочитал запись; каждое чтение позже прежнего. */
const phone = async (externalId: string, text: string | null, state = 'transferred') => {
  const items = [{ externalId, receivedAt, topicCode: 'ПР', text, address: { text: `ул. Записи ${externalId}` }, state }];
  const res = await k.t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: new Date(Date.now() - 50_000 + 1000 * ++read).toISOString(), items }, agent);
  expect([res.status, res.body.errors ?? []]).toEqual([200, []]);
  return (await k.sql(`select task_id from integration.calls where org_id = $1 and external_id = $2`, [k.orgId, externalId])).rows[0].task_id as string;
};
const named = async (id: string) =>
  (await k.sql(`select count(*)::int as n from audit.journal where object_id = $1 and action <> 'tasks.created' and details ? 'hazard'`, [id])).rows[0].n;
const get = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;
const live = async (id: string) => { await k.run(); return (await k.card(id))?.state === 'open'; };

describe.skipIf(!url)('запись СТЭК', () => {
  it('[3-D1] прочитали ещё раз — ничего; дописали опасность — сигнал один раз, новый текст виден', async () => {
    const id = await phone('s1', 'капает кран');
    const { version } = await get(id);
    await phone('s1', 'капает кран');
    expect(await get(id)).toMatchObject({ version, hazard: null });
    for (let i = 0; i < 3; i += 1) await phone('s1', 'капает кран, в подъезде пахнет газом');
    expect(await get(id)).toMatchObject({ hazard: 'gas', description: 'капает кран, в подъезде пахнет газом', originalText: 'капает кран' });
    expect(await named(id)).toBe(1);
    expect(await live(id)).toBe(true);
    const j = await k.sql(`select details from audit.journal where object_id = $1 and action = 'tasks.edit'`, [id]);
    expect(JSON.stringify(j.rows)).not.toContain('пахнет');
  });

  it('[3-D1] устранили, запись читают снова — тихо; исправили запятую — тихо; снова пахнет — новый сигнал', async () => {
    const id = await phone('s2', 'пахнет газом в подъезде');
    await k.run();
    expect((await k.end(id)).status).toBe(200);
    await phone('s2', 'пахнет газом в подъезде');
    await phone('s2', 'пахнет газом, в подъезде');
    expect(await live(id)).toBe(false);
    await phone('s2', 'пахнет газом, в подъезде. вечером опять пахнет');
    expect(await live(id)).toBe(true);
  });

  it('описание уже правил диспетчер — его слова остаются, новое добавляется', async () => {
    const id = await phone('s3', 'капает кран');
    await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Капает кран на кухне, код 12' });
    await phone('s3', 'капает кран, звонить вечером');
    expect((await get(id)).description).toBe('Капает кран на кухне, код 12\nИсправлено в записи звонка: капает кран, звонить вечером');
  });

  it('заявка закрыта: дописали опасность — новая заявка со ссылкой, один раз; без опасности или запись завершена — нет', async () => {
    const more = async () => (await k.sql(`select id, description, hazard from core.tasks where org_id = $1 and description like 'Дополнение к заявке%'`, [k.orgId])).rows;
    const id = await phone('s4', 'капает кран');
    const { number } = (await k.call('duty', 'POST', `/tasks/${id}/resolve`, { kind: 'consultation', note: 'Объяснили' })).body;
    await phone('s4', 'капает кран, перезвонить');
    await phone('s4', 'капает кран, перезвонить, пахнет газом', 'finished');
    expect(await more()).toEqual([]);
    for (let i = 0; i < 2; i += 1) await phone('s4', 'капает кран, снова пахнет газом на площадке');
    const rows = await more();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ hazard: 'gas', description: `Дополнение к заявке №${number}: капает кран, снова пахнет газом на площадке` });
    expect(await live(rows[0].id)).toBe(true);
  });
});
