// Уведомления о предложенной заявке: исполнителям, отзыв, без повторов. Сигналы людям — modules/signals/tests/dispatch.db.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { visible } from '../../../testing/visible.ts';
import { runPushFor, type Sender } from '../index.ts';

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
  await runPushFor(k.t.appPool, k.orgId, sender, { warn: () => undefined });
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

  it('во всех уведомлениях о заявке — только номер и вид работ', async () => {
    const x = await k.task({ title: 'Иванова, кв. 5', description: 'Секретный текст', applicantPhone: '+70000001234', address: { text: 'ул. Скрытая, 1', premise: 'кв. 5' } });
    await push();
    const all = [...sent];
    await k.run(5.1);
    await k.call('chief', 'POST', `/tasks/${x.id}/assign`, { assigneeId: k.ids.w1 });
    await push();
    all.push(...sent);
    expect(all.map((s) => s.type)).toEqual(expect.arrayContaining(['offer', 'offer_closed', 'assigned']));
    expect(visible(all)).not.toMatch(/Скрытая|кв\.|Иванова|Секретный|1234/);
  });

  it('взяли раньше, чем ушло уведомление, — предложение никому не шлётся', async () => {
    const x = await k.task();
    const [a, b] = await k.pending(x.id);
    await k.accept(a!, x.id);
    expect(await push()).toEqual([`${b}:offer_closed`]);
  });

  it('заявку отменили — предложение с телефонов убирается', async () => {
    const x = await k.task();
    await push();
    await k.call('disp', 'POST', `/tasks/${x.id}/cancel`, { reason: 'ошибка' });
    expect(await push()).toHaveLength(2);
    expect(sent.every((s) => s.type === 'offer_closed')).toBe(true);
  });
});
