// Третье ревью Codex, шире: бот не закрывает сам обращение, в котором не всё понятно. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { Kit } from '../../../testing/outages.ts';
import { Resident } from '../../../testing/resident.ts';

let k: Kit;
let bot = '';
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест бот закрывает сам');
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'no_water', workTypeId: k.ids.wt }] });
  await k.outage('lead', [k.place('h1')]);
});
afterAll(async () => k?.close());

const EXTRA = ['в подвале фонтан из трубы', 'из трубы бежит вода на пол', 'гудит труба', 'дверь подъезда не закрывается'];
const closed = async (p: Resident) => (await p.tasks()).map((t: { status: string }) => t.status).includes('closed');

describe.skipIf(!url)('бот при отключении', () => {
  it.each(EXTRA)('[3-B4] нет холодной воды, %s + кнопка «Во всём доме»: сама не закрывается', async (x) => {
    const p = new Resident(k, bot);
    await p.text(`Выдуманная 15 кв 3, нет холодной воды, ${x}`);
    await p.press('out:house');
    expect(await closed(p)).toBe(false);
  });
  it.each(EXTRA)('[3-B4] [3-B5] на вопрос о масштабе ответил: во всём доме, и %s: сама не закрывается, слова сохранены', async (x) => {
    const p = new Resident(k, bot);
    await p.text('Выдуманная 15 кв 3, нет холодной воды');
    const said = await p.text(`во всём доме, и ${x}`);
    expect(await closed(p)).toBe(false);
    // Фонтан в подвале — опасность: заявка уже у диспетчера, остаётся телефон. Остальное — обычный порядок.
    const danger = x.includes('фонтан');
    expect(said.includes('Об опасности уже сообщил')).toBe(danger);
    await (danger ? p.contact() : p.finish());
    const [task] = await p.tasks();
    expect(task.status).toBe('new');
    // Слова из ответа остались в обращении.
    expect(task.description).toContain(x);
  });
  it.each(['а у соседей вода', 'вода в квартире', 'вода по дому'])('[3-B4] слова знакомые, а вода где-то есть — «%s»: сама не закрывается ни в жалобе, ни в ответе', async (x) => {
    const [a, b] = [new Resident(k, bot), new Resident(k, bot)];
    await a.text(`Выдуманная 15 кв 3, нет холодной воды, ${x}`);
    await a.press('out:house');
    await b.text('Выдуманная 15 кв 3, нет холодной воды');
    await b.text(`во всём доме, ${x}`);
    expect([await closed(a), await closed(b)]).toEqual([false, false]);
  });
  it('[3-B5] вместо ответа о масштабе назвал поломку, потом нажал «Во всём доме»: слова не потеряны, сама не закрывается', async () => {
    const p = new Resident(k, bot);
    await p.text('Выдуманная 15 кв 3, нет холодной воды');
    await p.text('дверь скрипит');
    await p.press('hz:no');
    await p.press('out:house');
    expect(await closed(p)).toBe(false);
    await p.finish();
    expect((await p.tasks())[0]).toMatchObject({ status: 'new', description: expect.stringContaining('дверь скрипит'), outage: { link: 'check' }, attentionReason: 'outage_check' });
  });
  it('обычное «нет холодной воды» + «Во всём доме»: связано и закрыто, как решено', async () => {
    const p = new Resident(k, bot);
    await p.text('Выдуманная 15 кв 3, нет холодной воды, когда включат?');
    await p.press('out:house');
    expect(await closed(p)).toBe(true);
  });
});
