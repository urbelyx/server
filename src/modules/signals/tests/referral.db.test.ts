// Авария в доме другой организации: ни контактами, ни передачей её не закрыть, пока человек не закончил сигнал. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { withOrg } from '../../../db/pool.ts';
import { giveContacts } from '../../tasks/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
let partnerId: string;
let houses = 900;

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест аварии чужого дома');
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 600);
  partnerId = (await k.call('admin', 'POST', '/partners', { title: 'УК «Пример»', kinds: ['management'], phone: '0-00-02', contactChecked: true })).body.id;
  const agreement = { partnerId, performer: 'partner', houses: 'partner', basis: 'Выдуманный договор', validFrom: '2026-01-01', referralAllowed: true };
  expect((await k.call('admin', 'POST', '/agreements', agreement)).status).toBe(201);
});
afterAll(async () => k?.close());

/** Заявка в доме другой организации. */
async function foreign(text: string): Promise<string> {
  const { rows } = await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }]);
  const owner = await k.call('duty', 'POST', `/houses/${rows[0].id}/owner`, { kind: 'partner', partnerId, basis: 'Проверено по договору' });
  expect(owner.body).toMatchObject({ kind: 'foreign' });
  return k.phoneCall(text, k.ids.wt!, rows[0].id);
}

const KINDS = [['contacts', {}], ['passed', { acceptedBy: 'Выдуманный' }]] as const;
const refer = async (id: string, kind: 'contacts' | 'passed', extra: object = {}) => {
  const r = await k.call('duty', 'POST', `/tasks/${id}/referral`, { kind, partnerId, ...extra });
  return r.status === 200 ? 200 : r.body.code;
};
const byBot = (id: string) => withOrg(k.t.appPool, k.orgId, (db) => giveContacts(db, k.orgId, k.ids.duty!, id));
const task = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;
const signalEnded = async (id: string) => (await k.signal('emergency', id)).ended_at !== null;

describe.skipIf(!url)('передача другой организации и авария', () => {
  it.each(KINDS)('%s: пока сигнал идёт — отказ диспетчеру и боту, сигнал жив; после «Не авария» — можно', async (kind, extra) => {
    const id = await foreign('Пахнет газом');
    // Сигнал ещё не открыт проходом, но авария уже идёт.
    expect([await refer(id, kind, extra), await byBot(id)]).toEqual(['emergency_task', null]);
    await k.run();
    expect([await refer(id, kind, extra), await byBot(id)]).toEqual(['emergency_task', null]);
    expect(await signalEnded(id)).toBe(false);
    expect(await task(id)).toMatchObject({ status: 'new', resolution: null, referral: null });
    expect((await k.end(id, 'dismiss')).status).toBe(200);
    expect(await refer(id, kind, extra)).toBe(200);
  });

  it('опасность дописали после «Не авария»: снова отказ, пока не решит человек', async () => {
    const id = await foreign('Пахнет газом');
    await k.run();
    await k.end(id, 'dismiss');
    expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Снова пахнет газом' })).status).toBe(200);
    await k.run();
    expect([await refer(id, 'contacts'), await byBot(id)]).toEqual(['emergency_task', null]);
    expect(await signalEnded(id)).toBe(false);
  });

  it.each(KINDS)('%s: заметка сама называет опасность — отказ, заявка открыта, людей зовём; «газом не пахнет» не мешает', async (kind, extra) => {
    const id = await foreign('Капает кран');
    expect(await refer(id, kind, { ...extra, note: 'Жительница говорит, пахнет газом' })).toBe('emergency_active');
    expect(await task(id)).toMatchObject({ status: 'new', resolution: null, referral: null, emergency: true });
    await k.run();
    expect((await k.end(id, 'dismiss')).status).toBe(200);
    expect(await refer(id, kind, { ...extra, note: 'Газом не пахнет' })).toBe(200);
  });

  it('опасность и контакты одновременно: аварийная заявка контактами не закрывается', async () => {
    for (let i = 0; i < 5; i++) {
      const id = await foreign('Течёт батарея');
      const [edit, gave] = await Promise.all([
        k.call('duty', 'PATCH', `/tasks/${id}`, { description: 'Течёт батарея, пахнет газом' }), refer(id, 'contacts')]);
      // Кто первым занял заявку, тот и прошёл; второму — отказ.
      expect([edit.status, gave]).toEqual(gave === 200 ? [409, 200] : [200, 'emergency_task']);
      const now = await task(id);
      expect([now.status, now.hazard]).toEqual(gave === 200 ? ['closed', null] : ['new', 'gas']);
    }
  });
});
