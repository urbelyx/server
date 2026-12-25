// Два действия помешали друг другу в базе: прерванное повторяется само, человек получает ответ, а запись звонка не теряется. Данные выдуманные.
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other: pg.PoolClient;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест 4-Е: одновременные действия');
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 600);
  other = await k.t.admin.connect();
});
afterEach(async () => other?.query('rollback'));
afterAll(async () => {
  other?.release();
  await k?.close();
});

/** Дождаться, пока начатый запрос упрётся в строку, которую держит «сосед». */
async function stuck(): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await k.sql(`select 1 from pg_stat_activity where datname = current_database() and pg_backend_pid() <> pid and cardinality(pg_blocking_pids(pid)) > 0`);
    if (rows.length) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('запрос никого не ждёт');
}
/** «Сосед» держит заявку, запрос ждёт её, и тут «сосед» берётся за то, что держит запрос: база прервёт запрос. */
async function crossed(wanted: string, request: Promise<{ status: number; body: unknown }>) {
  await stuck();
  const { rowCount } = await other.query(wanted);
  expect(rowCount).toBeGreaterThan(0);
  await other.query('commit');
  return request;
}
const hold = async (taskId: string) => {
  await other.query('begin');
  await other.query('select 1 from core.tasks where id = $1 for update', [taskId]);
};

describe.skipIf(!url)('встречные действия', () => {
  it('[4-F2] «Авария устранена» прервана базой — повторяется сама, человек видит обычный ответ', async () => {
    const id = await k.phoneCall('Пахнет газом', k.ids.wt);
    await k.run();
    const c = await k.card(id);
    await hold(id);
    const res = await crossed(`update core.signals set step = step where id = '${c.id}'`, k.call('duty', 'POST', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis: 'Проверили на месте' }));
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect((await k.signal('emergency', id)).ended_at).not.toBeNull();
  });

  it('[5-F1] сигнал аварии в тот же миг завела фоновая проверка: действие повторяется само, а не отвечает ошибкой', async () => {
    const h = await k.home();
    const [a, b] = [await h.call('Пахнет газом в подъезде 1'), await h.call('Пахнет газом в подъезде 5')];
    await k.run();
    const [ca, cb] = [await k.card(a), await k.card(b)];
    await k.sql(`update core.signals set ended_at = now(), end_reason = 'cause_gone' where id = $1`, [cb.id]);
    await other.query('begin');
    await other.query(`update core.signals set ended_at = null, end_reason = null where id = $1`, [cb.id]);
    const merge = k.call('duty', 'POST', `/dangers/${ca.dangers[0].id}/merge`, {
      into: cb.dangers[0].id, version: ca.dangers[0].version, intoVersion: cb.dangers[0].version, reason: 'Одна утечка',
    });
    await stuck();
    await other.query('commit');
    const res = await merge;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await k.card(a)).id).toBe(cb.id);
    await h.done();
  });

  it('[4-F2] пачка звонков прервана базой — приходит целиком со второго раза, ни одна запись не отклонена', async () => {
    const agent = (await issueAgentKey(k.t.appPool, k.orgId, 'агент')).token;
    const call = (n: string, text: string) => ({
      externalId: n, receivedAt: new Date().toISOString(), topicCode: 'ВОДА', topicLabel: 'Вода', text, address: { text: 'ул. Выдуманная, 1' }, applicantPhone: null, state: 'transferred',
    });
    const push = (items: object[]) => k.t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items }, agent);
    expect((await push([call('one', 'капает кран')])).body).toMatchObject({ created: 1 });
    const id = (await k.sql(`select id from core.tasks where org_id = $1 and source_external_id like '%one'`, [k.orgId])).rows[0].id as string;
    await hold(id);
    // Новый звонок уже занял счётчик номеров заявок, а прежняя запись ждёт свою заявку.
    const res = await crossed(`update core.task_numbers set last = last where org_id = '${k.orgId}'`, push([call('two', 'течёт труба'), call('one', 'капает кран на кухне')]));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: 1, updated: 1, rejected: [] });
  });
});
