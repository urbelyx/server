// Житель пишет боту во время отключения (решение владельца 23.12) — от сообщения до задачи. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { at, Kit } from '../../../testing/outages.ts';
import { notifyStatuses } from '../service/notify.ts';

let k: Kit;
let bot = '';
let n = 0;
let water: { id: string };
const notify = () => withOrg(k.t.appPool, k.orgId, (db) => notifyStatuses(db, k.orgId));

class Resident {
  readonly id = `u-${++n}`;
  async say(extra: object): Promise<string> {
    const event = {
      eventId: `e${++n}`, channel: 'max', kind: 'message', chat: { id: `chat-${this.id}`, kind: 'dialog' }, sender: { id: this.id, name: 'Тест Житель' },
      sentAt: new Date().toISOString(), ...extra,
    };
    expect((await k.t.api.raw('POST', '/channel/events', event, bot)).status).toBe(202);
    return this.read();
  }
  text = (text: string) => this.say({ text });
  press = (button: string) => this.say({ kind: 'button', button });
  contact = () => this.say({ contact: { phone: '+79000000000', verified: true } });
  async read(): Promise<string> {
    await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
    const out = (await k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot)).body.items as { id: string; text: string }[];
    for (const m of out) await k.t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
    return out.length ? [...out.map((m) => m.text), await this.read()].filter(Boolean).join('\n') : '';
  }
  async tasks() {
    const { rows } = await k.sql(
      `select l.task_id as id from channel.task_links l where l.org_id = $1 and l.chat_id = $2 order by l.number`, [k.orgId, `chat-${this.id}`]);
    return Promise.all(rows.map((r) => k.task(r.id)));
  }
  /** Дойти до конца обычной заявки. */
  async finish(): Promise<void> {
    await this.contact();
    await this.press('hz:no');
    expect(await this.press('send')).toContain('принята');
  }
}

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест бота при отключении');
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await k.person('lead', ['dispatcher']);
  await k.powers('lead', null);
  await k.ok('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'no_water', workTypeId: k.ids.wt }] });
  water = await k.outage('lead', [k.place('h1')]);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('житель и отключение', () => {
  it('во всём доме: обращения каждого жителя сохранены отдельно и связаны, ремонтной заявки нет', async () => {
    const people = [new Resident(), new Resident(), new Resident(), new Resident()];
    for (const p of people) {
      const first = await p.text('Выдуманная 15 кв 7, нет холодной воды, когда включат?');
      expect(first).toContain('Причина: Порыв на вводе. Срок восстановления пока не сообщили');
      expect(await p.press('out:house')).toContain('связал с этим отключением');
      expect(await p.tasks()).toEqual([expect.objectContaining({
        status: 'closed', resolution: 'outage', emergencyGroup: null, assigneeId: null, outage: expect.objectContaining({ id: water.id, link: 'linked' }),
      })]);
    }
    expect((await k.ok('lead', 'GET', `/outages/${water.id}`)).reports).toEqual({ check: 0, linked: 4 });
    // О связи бот уже сказал: отдельного «закрыта» не приходит.
    await notify();
    expect(await people[0]!.read()).toBe('');
    expect(await people[0]!.press('my')).toContain('связана с отключением');
  });

  it('диспетчер направил на ремонт — житель узнаёт о ходе работ как обычно', async () => {
    const p = new Resident();
    await p.text('Выдуманная 15 кв 9, нет воды во всем доме');
    const [task] = await p.tasks();
    await k.ok('disp', 'POST', `/tasks/${task.id}/outage-repair`, {});
    await k.sql(`update core.tasks set status = 'in_progress', assignee_id = $2 where id = $1`, [task.id, k.ids.disp]);
    await notify();
    expect(await p.read()).toContain('взята в работу');
  });

  it('только у меня — обычная заявка с пояснением для диспетчера', async () => {
    const p = new Resident();
    await p.text('Выдуманная 15 кв 8, нет воды');
    await p.press('out:own');
    await p.finish();
    const [task] = await p.tasks();
    expect(task).toMatchObject({ status: 'new', outage: null });
    expect(task.description).toContain('так только у него');
  });
});

describe.skipIf(!url)('вместе с ответом об отключении житель назвал опасность или поломку', () => {
  it.each([['во всём доме, и пахнет газом', 'gas'], ['у соседей тоже нет, и кран течёт', null]])('%s — заявка не закрыта', async (answer, hazard) => {
    const p = new Resident();
    expect(await p.text('Выдуманная 15 кв 5, нет воды')).toContain('во всём доме или только у вас');
    expect(await p.text(answer)).not.toContain('связал с этим отключением');
    await p.finish();
    const [task] = await p.tasks();
    expect(task).toMatchObject({ status: 'new', outage: null, hazard });
  });
});

describe.skipIf(!url)('отключение меняется по ходу разговора', () => {
  it('срок прошёл — задача ждёт решения диспетчера', async () => {
    await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [water.id]);
    const p = new Resident();
    expect(await p.text('Выдуманная 15 кв 3, нет воды')).toContain('срок восстановления уже прошёл');
    await p.finish();
    expect(await p.tasks()).toEqual([expect.objectContaining({ status: 'new', attentionReason: 'outage_overdue', outage: expect.objectContaining({ link: 'check' }) })]);
    await k.ok('lead', 'POST', `/outages/${water.id}/terms`, { plannedEndAt: at(120) });
  });

  it('к ждущей проверки заявке житель дописал про газ — связь снята, аварийный порядок, отключением не закрыть', async () => {
    await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [water.id]);
    const p = new Resident();
    await p.text('Выдуманная 15 кв 5, нет воды');
    await p.finish();
    const add = `add:${(await p.tasks())[0].number}`;
    await p.press(add);
    expect(await p.text('Когда починят?')).toContain('Добав');
    expect((await p.tasks())[0]).toMatchObject({ outage: { link: 'check' }, hazard: null });
    await p.press(add);
    await p.text('В подъезде пахнет газом');
    const [task] = await p.tasks();
    expect(task).toMatchObject({ status: 'new', hazard: 'gas', outage: null, attentionReason: null });
    const r = await k.ok('disp', 'POST', `/outages/${water.id}/tasks`, { taskIds: [task.id], note: 'Воду дали' });
    expect(r.items).toMatchObject([{ linked: false, code: 'hazard_open' }]);
    await k.ok('lead', 'POST', `/outages/${water.id}/terms`, { plannedEndAt: at(120) });
  });

  it('отключение подтвердили, пока житель оформлял заявку, — она уходит на проверку, а после подтверждения житель узнаёт', async () => {
    const p = new Resident();
    expect(await p.text('Выдуманная 16 кв 3, нет воды')).toContain('телефон');
    await p.contact();
    await p.press('hz:no');
    const o = await k.outage('lead', [k.place('h2')]);
    await p.press('send');
    const [task] = await p.tasks();
    expect(task).toMatchObject({ attentionReason: 'outage_check', outage: { id: o.id, link: 'check' } });
    await k.ok('disp', 'POST', `/outages/${o.id}/tasks`, { taskIds: [task.id] });
    await notify();
    expect(await p.read()).toContain('связано с отключением по вашему адресу');
  });

  it('восстановили — новая жалоба снова обычная заявка', async () => {
    await k.ok('lead', 'POST', `/outages/${water.id}/restore`, {});
    const p = new Resident();
    expect(await p.text('Выдуманная 15 кв 4, нет воды')).not.toContain('отключение');
    await p.finish();
    expect(await p.tasks()).toEqual([expect.objectContaining({ status: 'new', outage: null })]);
  });
});

describe.skipIf(!url)('дом другой организации', () => {
  it('сначала причина отключения; «только у меня» — контакты; срок прошёл — диспетчеру, а не контакты', async () => {
    await k.foreignHouse('h4');
    const o = await k.outage('lead', [k.place('h4')]);
    const [house, own, late] = [new Resident(), new Resident(), new Resident()];
    expect(await house.text('Выдуманная 18 кв 1, нет воды')).toContain('Порыв на вводе');
    expect(await house.press('out:house')).toContain('связал с этим отключением');
    expect(await own.text('Выдуманная 18 кв 2, нет воды')).toContain('Порыв на вводе');
    expect(`${await own.press('out:own')}${await own.press('hz:no')}`).toContain('0-00-02');
    expect(await own.tasks()).toEqual([expect.objectContaining({ status: 'closed', resolution: 'contacts_given', outage: null })]);
    await k.sql(`update core.outages set planned_end_at = now() - interval '5 minutes' where id = $1`, [o.id]);
    expect(await late.text('Выдуманная 18 кв 3, нет воды')).toContain('срок восстановления уже прошёл');
    await late.finish();
    expect(await late.tasks()).toEqual([expect.objectContaining({
      status: 'new', attentionReason: 'foreign_house', outage: expect.objectContaining({ link: 'check' }),
    })]);
  });
});
