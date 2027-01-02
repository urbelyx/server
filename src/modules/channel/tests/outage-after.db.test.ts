// Обращение уже закрыто отключением, а житель дописал (решение владельца 24.12, пункт 5): то же обращение возвращается в работу. Данные выдуманные.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { withOrg } from '../../../db/pool.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { at, Kit } from '../../../testing/outages.ts';
import { Resident } from '../../../testing/resident.ts';
import { notifyStatuses } from '../service/notify.ts';

process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'after-photos-'));
let k: Kit;
let bot = '';
let water: { id: string };
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест дописанного после закрытия');
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'no_water', workTypeId: k.ids.wt }] });
  await k.ok('admin', 'PATCH', '/settings', { emergencyThreshold: 100 });
  water = await k.outage('lead', [k.place('h1')]);
});
afterAll(async () => k?.close());

/** Житель, чьё обращение бот сам закрыл отключением. */
async function closed(house = '15') {
  const p = new Resident(k, bot);
  await p.text(`Выдуманная ${house} кв 3, нет холодной воды`);
  await p.press('out:house');
  const [old] = await p.tasks();
  expect(old).toMatchObject({ status: 'closed', resolution: 'outage' });
  return { p, old, now: async () => { const list = await p.tasks(); expect(list).toHaveLength(1); return list[0]; } };
}
const actions = async (id: string) => (await k.ok('disp', 'GET', `/tasks/${id}/history`)).items.map((h: { action: string }) => h.action);

describe.skipIf(!url)('дописал к закрытому отключением', () => {
  it.each([
    ['Из трубы в подвале хлещет вода', 'flood'], ['В подъезде пахнет газом', 'gas'], ['Света тоже нет', null],
  ])('[3-D5] %s — то же обращение снова в работе', async (text, hazard) => {
    const { p, old, now } = await closed();
    await p.press(`add:${old.number}`);
    expect(await p.text(text)).toContain(`Обращение №${old.number} было закрыто из-за отключения. Вернул его в работу`);
    expect(await now()).toMatchObject({ id: old.id, number: old.number, status: 'new', resolution: null, outage: null, hazard, residentWaiting: true });
    expect(await actions(old.id)).toContain('outage_repair');
  });

  it('[3-D5] следующее сообщение без кнопки относится к этому же обращению', async () => {
    const { p, old, now } = await closed();
    await p.text('Из трубы в подвале хлещет вода');
    expect(await now()).toMatchObject({ id: old.id, status: 'new', outage: null });
  });

  it('непонятное или фото — диспетчеру на проверку; связал снова — жителю сообщили ещё раз', async () => {
    const [a, b] = [await closed(), await closed()];
    expect(await a.p.text('Приезжайте скорее')).toContain('диспетчер прочитает и решит');
    await b.p.addPhoto(await sharp({ create: { width: 40, height: 30, channels: 3, background: '#888' } }).png().toBuffer());
    for (const x of [a, b]) expect(await x.now()).toMatchObject({ status: 'new', outage: { id: water.id, link: 'check' }, attentionReason: 'outage_check', residentWaiting: true });
    const items = async (body: object) => (await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, body)).items;
    expect(await items({ taskIds: [a.old.id, b.old.id] })).toMatchObject([{ code: 'reason_needed' }, { code: 'reason_needed' }]);
    expect(await items({ taskIds: [a.old.id], note: 'Созвонился', expectedVersion: (await a.now()).version })).toMatchObject([{ linked: true }]);
    await withOrg(k.t.appPool, k.orgId, (db) => notifyStatuses(db, k.orgId));
    expect(await a.p.read()).toContain('связано с отключением');
  });

  it('«спасибо», «жду» и «воды всё ещё нет», пока отключение идёт, ничего не открывают', async () => {
    const { p, old, now } = await closed();
    await p.text('Спасибо');
    await p.press(`add:${old.number}`);
    expect(await p.text('Хорошо, жду')).toContain('Записал');
    expect(await now()).toMatchObject({ status: 'closed', residentWaiting: false });
    expect(await p.text('Холодной воды всё ещё нет')).toContain('Записал');
    expect(await now()).toMatchObject({ status: 'closed', residentWaiting: true });
    expect(await p.text('Какие часы приёма?')).not.toContain('Записал');
    expect((await now()).status).toBe('closed');
  });
});

describe.skipIf(!url)('дописал после закрытия: порядок и время', () => {
  it('закрытая обычным порядком заявка не открывается', async () => {
    const p = new Resident(k, bot);
    await p.text('Выдуманная 17 кв 3, капает кран');
    await p.finish();
    const [task] = await p.tasks();
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [task.id]);
    expect(await p.press(`add:${task.number}`)).toContain('уже завершена');
  });

  it('[3-D5] пишет в ту минуту, когда диспетчер подтверждает связь списком: поломка в работе при любом порядке', async () => {
    await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [water.id]);
    for (let i = 0; i < 8; i++) {
      const p = new Resident(k, bot);
      await p.text('Выдуманная 15 кв 4, нет холодной воды');
      await p.finish();
      const id = (await p.tasks())[0].id;
      const add = i % 2 ? 'Из трубы хлещет вода' : 'Пахнет газом';
      await Promise.all([p.add({ text: add }), k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [id] })]);
      expect(await k.task(id)).toMatchObject({ status: 'new', outage: null, hazard: i % 2 ? 'flood' : 'gas', residentWaiting: true });
    }
    await k.ok('lead', 'POST', `/outages/${water.id}/terms`, { plannedEndAt: at(120) });
  });

  it('воду дали, а у него нет — «напишите сюда» возвращает обращение в работу', async () => {
    const { p, old, now } = await closed();
    await k.ok('lead', 'POST', `/outages/${water.id}/restore`, {});
    await p.press(`add:${old.number}`);
    expect(await p.text('Холодной воды так и нет')).toContain('Вернул его в работу');
    expect(await now()).toMatchObject({ id: old.id, status: 'new', outage: null });
  });
});

describe.skipIf(!url)('часть дома уже включили', () => {
  it('подъезд неизвестен: «воды всё нет» и новая жалоба — диспетчеру, сами не закрываются', async () => {
    const part = await k.outage('lead', [k.place('h2')]);
    const { p, now } = await closed('16');
    await k.ok('lead', 'POST', `/outages/${part.id}/restore`, { places: [k.place('h2', { entrances: ['2'] })] });
    await p.text('Холодной воды всё ещё нет');
    expect(await now()).toMatchObject({ status: 'new', outage: { id: part.id, link: 'check' }, attentionReason: 'outage_check' });
    const other = new Resident(k, bot);
    expect(await other.text('Выдуманная 16 кв 8, нет холодной воды')).toContain('В части вашего дома сейчас');
    await other.press('out:house');
    expect((await other.tasks()).map((t: { status: string }) => t.status)).not.toContain('closed');
  });
});
