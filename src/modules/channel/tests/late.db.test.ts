// Житель дописал к заявке, которая ждёт проверки связи с отключением (второе ревью Codex, замечание 2). Данные выдуманные.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { Kit } from '../../../testing/outages.ts';
import { Resident } from '../../../testing/resident.ts';

process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'late-photos-'));
let k: Kit;
let bot = '';
let flat = 0;
let water: { id: string };
interface Item { linked: boolean; code?: string }

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест дописанного при отключении');
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'no_water', workTypeId: k.ids.wt }] });
  await k.ok('admin', 'PATCH', '/settings', { emergencyThreshold: 100 });
  water = await k.outage('lead', [k.place('h1')]);
  await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [water.id]);
});
afterAll(async () => k?.close());

/** Заявка о холодной воде, которая ждёт диспетчера. */
async function waiting(): Promise<{ p: Resident; id: string }> {
  const p = new Resident(k, bot);
  await p.text(`Выдуманная 15 кв ${++flat}, нет холодной воды`);
  await p.finish();
  const [task] = await p.tasks();
  expect(task).toMatchObject({ status: 'new', outage: { id: water.id, link: 'check' } });
  return { p, id: task.id };
}
const link = async (ids: string[], extra: object = {}): Promise<Item[]> => (await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: ids, ...extra })).items;
const state = async (id: string) => k.task(id);

describe.skipIf(!url)('житель дописал к заявке, ждущей проверки отключения', () => {
  it('тест Codex: «Течёт кран только у меня» — подтверждение отключения заявку не закрывает', async () => {
    const { p, id } = await waiting();
    const extra = 'Течёт кран только у меня';
    await p.add({ text: extra });
    const notes = await k.sql('select text from channel.task_messages where task_id=$1 and side=$2', [id, 'resident']);
    expect(notes.rows.map((r) => r.text)).toContain(extra);
    await link([id]);
    expect((await state(id)).status).not.toBe('closed');
  });

  it.each([['Течёт кран только у меня', 'own_fault'], ['Света тоже нет', 'other_resource']])('«%s» — сразу обычная заявка; старый список её не свяжет, и с причиной тоже', async (text, code) => {
    const { p, id } = await waiting();
    const other = await waiting();
    await p.add({ text });
    const t = await state(id);
    expect(t).toMatchObject({ status: 'new', outage: null, attentionReason: null, residentWaiting: true });
    expect(await link([id, other.id])).toMatchObject([{ linked: false, code }, { linked: true }]);
    expect(await link([id], { note: 'Всё равно отключение', expectedVersion: t.version })).toMatchObject([{ linked: false, code }]);
    expect((await k.ok('disp', 'GET', `/tasks/${id}/history`)).items.map((h: { action: string }) => h.action)).toContain('outage_off');
  });

  it.each(['непонятные слова', 'одно фото'])('%s — только отдельно и с причиной, сообщение остаётся непрочитанным', async (what) => {
    const { p, id } = await waiting();
    if (what === 'одно фото') await p.addPhoto(await sharp({ create: { width: 40, height: 30, channels: 3, background: '#888' } }).png().toBuffer());
    else await p.add({ text: 'Приезжайте скорее' });
    const t = await state(id);
    expect(t).toMatchObject({ outage: { link: 'check' }, attentionReason: 'outage_overdue', residentWaiting: true });
    expect(await link([id])).toMatchObject([{ linked: false, code: 'reason_needed' }]);
    // Отметили прочитанным — решение с причиной всё равно нужно.
    await k.ok('disp', 'POST', `/tasks/${id}/resident-messages/read`);
    expect(await link([id])).toMatchObject([{ linked: false, code: 'reason_needed' }]);
    await p.add({ text: 'Ау' });
    const { version } = await state(id);
    expect(await link([id], { note: 'Созвонился: речь о воде', expectedVersion: version })).toMatchObject([{ linked: true }]);
    expect(await state(id)).toMatchObject({ status: 'closed', resolution: 'outage', residentWaiting: true });
  });

});

describe.skipIf(!url)('дописанное и подтверждение связи', () => {
  it('«Спасибо» и «воды всё ещё нет» связать не мешают; непрочитанное не пропадает', async () => {
    const [a, b] = [await waiting(), await waiting()];
    await a.p.add({ text: 'Спасибо!' });
    await b.p.add({ text: 'Холодной воды всё ещё нет' });
    expect(await link([a.id, b.id])).toMatchObject([{ linked: true }, { linked: true }]);
    expect(await state(a.id)).toMatchObject({ status: 'closed', residentWaiting: true });
  });

  it('дописал, пока диспетчер писал причину, — причина к новому сообщению не относится', async () => {
    const { p, id } = await waiting();
    const seen = (await state(id)).version;
    await p.add({ text: 'Приезжайте скорее' });
    expect(await link([id], { note: 'Нет воды по всему дому', expectedVersion: seen })).toMatchObject([{ linked: false, code: 'stale_version' }]);
    expect((await k.call('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [id], note: 'Без версии' })).status).toBe(400);
    expect((await state(id)).status).toBe('new');
  });

  it('дописал и подтвердили одновременно: либо заявка открыта, либо жителю сказали, что она закрыта', async () => {
    for (let i = 0; i < 6; i++) {
      const { p, id } = await waiting();
      const [reply, [item]] = await Promise.all([p.add({ text: 'Течёт кран только у меня' }), link([id])]);
      const t = await state(id);
      expect(t.status === 'closed').toBe(item!.linked);
      if (item!.linked) expect(reply).not.toContain('Добав');
      else expect(t.outage).toBeNull();
    }
  });
});
