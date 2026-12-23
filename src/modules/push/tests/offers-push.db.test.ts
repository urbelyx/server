// Уведомления о предложенной заявке: исполнителям, отзыв, один сигнал людям без повторов.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { runPush, type Sender } from '../index.ts';

const k = new Kit(['w1', 'w2', 'w3']);
let sent: { who: string; type: string; title: string; data: Record<string, string> }[] = [];
const sender: Sender = {
  send: async (m) => {
    sent.push({ who: m.token.split('-')[0]!, type: m.data.type!, title: m.data.title!, data: m.data });
    return { ok: true };
  },
};
const push = async () => {
  sent = [];
  await runPush(k.t.appPool, sender, { warn: () => undefined });
  return sent.map((s) => `${s.who}:${s.type}`).sort();
};

beforeAll(async () => {
  if (!url) return;
  await k.start('Тест уведомления подбора');
  await k.person('master', ['master'], 'master');
  await k.person('disp2', ['dispatcher']);
  for (const w of k.names) await k.shift(w, -1, 9);
  for (const p of [...k.names, 'chief', 'master', 'disp', 'disp2']) {
    await k.call(p, 'PUT', '/me/device', { provider: 'fcm', token: `${p}-token-aaaaaaaaaaaaaaaaaaaaaaa` });
  }
  await push();
}, 60_000);
afterEach(async () => {
  if (!url) return;
  await k.clear();
  await push();
});
afterAll(async () => k.t?.close());

describe.skipIf(!url)('уведомления подбора', () => {
  it('предложение — двоим, руководителю «без исполнителя» не идёт; приняли — у второго убрать', async () => {
    const x = await k.task();
    const [a, b] = await k.pending(x.id);
    expect(await push()).toEqual([`${a}:offer`, `${b}:offer`]);
    expect(sent[0]!.data).toMatchObject({ screen: 'offers', taskId: x.id, title: `Вам предложена заявка №${x.number}`, body: 'Течь' });
    expect(JSON.stringify(sent)).not.toMatch(/ул\.|кв\./);
    await k.accept(a!, x.id);
    expect(await push()).toEqual([`${b}:offer_closed`]);
    expect(await push()).toEqual([]);
  });

  it('взяли раньше, чем ушло уведомление, — предложение никому не шлётся', async () => {
    const x = await k.task();
    const [a, b] = await k.pending(x.id);
    await k.accept(a!, x.id);
    expect(await push()).toEqual([`${b}:offer_closed`]);
  });

  it('никто не принял — один сигнал начальнику и диспетчерам, мастеру нет', async () => {
    const x = await k.task();
    await k.run(6);
    await k.run(11);
    await k.run(12);
    await push();
    const alerts = sent.filter((s) => s.type === 'escalated');
    expect(alerts.map((s) => s.who).sort()).toEqual(['chief', 'disp', 'disp2']);
    expect(alerts[0]!.title).toBe(`Никто не принял заявку №${x.number}`);
    expect(sent.some((s) => s.type === 'unassigned')).toBe(false);
  });

  it('дежурный диспетчер есть — только ему; начальник в отпуске — мастеру', async () => {
    await k.t.admin.query(`insert into core.service_members (org_id, person_id, service_id, position) values ($1, $2, $3, 'worker')`, [k.orgId, k.ids.disp2, k.ids.svc]);
    await k.shift('disp2', -1, 9);
    await k.call('admin', 'POST', '/absences', { personId: k.ids.chief, kind: 'vacation',
      startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString() });
    await k.task({ workTypeId: await k.work({ code: 'nospec' }) });
    expect(await push()).toEqual(['disp2:escalated', 'master:escalated']);
  });

  it('заявку отменили — предложение с телефонов убирается', async () => {
    const x = await k.task();
    await push();
    await k.call('disp', 'POST', `/tasks/${x.id}/cancel`, { reason: 'ошибка' });
    expect(await push()).toHaveLength(2);
    expect(sent.every((s) => s.type === 'offer_closed')).toBe(true);
  });
});
