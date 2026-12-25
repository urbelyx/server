// Подбор исполнителя и сигналы: одна заявка — один сигнал, без второго уведомления о том же. Данные выдуманные.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { runPushFor, type Sender } from '../../push/index.ts';
import { runEscalation } from '../../tasks/index.ts';
import { runForOrg } from '../service/run.ts';

const k = new Kit(['w1', 'w2']);
let sent: string[] = [];
const sender: Sender = {
  send: async (m) => {
    sent.push(`${m.token.split('-')[0]}:${m.data.type}`);
    return { ok: true };
  },
};
const log = { warn: () => undefined };
/** Всё, что ушло на телефоны: разовые события и сигналы. Только своя организация: в общей базе проверок их сотни. */
const phones = async () => {
  sent = [];
  await runPushFor(k.t.appPool, k.orgId, sender, log);
  await runForOrg(k.t.appPool, k.orgId, sender, log);
  return sent.sort();
};
const open = async (id: string): Promise<string[]> =>
  (await k.t.admin.query(`select kind from core.signals where subject_id = $1 and ended_at is null order by kind`, [id])).rows.map((r) => r.kind);
const toPeople = (list: string[]) => list.filter((x) => !x.includes(':offer'));

beforeAll(async () => {
  if (!url) return;
  await k.start('Тест сигналы подбора');
  await k.t.admin.query(`insert into core.service_members (org_id, person_id, service_id, position) values ($1, $2, $3, 'worker')`, [k.orgId, k.ids.disp, k.ids.svc]);
  // Начальник и диспетчер на смене: сигнал дойдёт и ночью, когда проверки запускаются в нерабочее время.
  for (const p of [...k.names, 'chief', 'disp']) await k.shift(p, -1, 9);
  for (const p of [...k.names, 'chief', 'disp']) {
    await k.call(p, 'PUT', '/me/device', { provider: 'fcm', token: `${p}-token-aaaaaaaaaaaaaaaaaaaaaaa` });
  }
  await phones();
}, 60_000);
afterEach(async () => {
  if (!url) return;
  await k.clear();
  await phones();
});
afterAll(async () => k.t?.close());

describe.skipIf(!url)('сигналы подбора', () => {
  it('никто не принял — начальнику и дежурному диспетчеру по одному; назначили — сигнал закрыт', async () => {
    const x = await k.task();
    await k.run(6);
    await k.run(11);
    await k.run(12);
    expect(await open(x.id)).toEqual(['not_accepted']);
    expect(toPeople(await phones())).toEqual(['chief:not_accepted', 'disp:not_accepted']);
    expect(toPeople(await phones())).toEqual([]);
    await k.call('disp', 'POST', `/tasks/${x.id}/assign`, { assigneeId: k.ids.w1 });
    expect(await open(x.id)).toEqual([]);
  });

  it('у вида работ нет специальности — только дежурному диспетчеру', async () => {
    const x = await k.task({ workTypeId: await k.work({ code: 'nospec' }) });
    expect(await open(x.id)).toEqual(['needs_manual']);
    expect(await phones()).toEqual(['disp:needs_manual']);
  });

  it('смена идёт, а подходящих нет, и срок истечёт до следующей смены — один сигнал, не два', async () => {
    await k.person('elec', ['worker'], 'worker', ['electrician']);
    await k.shift('elec', 48, 57);
    const wt = await k.work({ code: 'light', specialties: ['electrician'], dueMinutes: 600 });
    const x = await k.task({ workTypeId: wt });
    expect((await k.alerts(x.id)).sort()).toEqual(['due_before_shift', 'no_candidates']);
    expect(await open(x.id)).toEqual(['not_accepted']);
    expect(await phones()).toEqual(['chief:not_accepted', 'disp:not_accepted']);
  });

  it('пока идёт подбор, «не взяли» не поднимается', async () => {
    await k.call('admin', 'PATCH', `/services/${k.ids.svc}`, { escalation: { notTakenMinutes: 1, directorAfterMinutes: null } });
    const x = await k.task();
    await runEscalation(k.t.appPool, new Date(Date.now() + 4 * 60_000));
    expect((await k.get(x.id)).escalationLevel).toBe(0);
    await k.call('admin', 'PATCH', `/services/${k.ids.svc}`, { escalation: { notTakenMinutes: 30, directorAfterMinutes: null } });
  });
});

/** «Не авария» — с тем, что человек видел на карточке сигнала. */
async function dismiss(taskId: string) {
  const items = (await k.call('disp', 'GET', '/signals')).body.items as { id: string; taskId: string; kind: string; dangersVersion: string | null }[];
  const s = items.find((i) => i.taskId === taskId && i.kind === 'emergency')!;
  expect((await k.call('disp', 'POST', `/signals/${s.id}/dismiss`, { dangersVersion: s.dangersVersion, basis: 'Проверили на месте' })).status).toBe(200);
}
const declined = async (id: string) =>
  (await k.t.admin.query(`select details from audit.journal where object_id = $1 and action = 'tasks.offer_declined'`, [id])).rows.map((r) => r.details);

describe.skipIf(!url)('опасность и подбор', () => {
  it('признак опасности — аварийный порядок, исполнителям не предлагается; аварию сняли — подбор начинается', async () => {
    const x = await k.task({ description: 'Сильный запах газа в подъезде' });
    expect(x.hazard).not.toBeNull();
    expect(await k.pending(x.id)).toEqual([]);
    expect(await phones()).toEqual(['chief:emergency', 'disp:emergency']);
    await dismiss(x.id);
    await k.run();
    expect(await k.pending(x.id)).toEqual(['w1', 'w2']);
  });

  it('[3-распределение] отказ со словами об опасности — тревога сразу, предложение второго отозвано, следующему не предлагаем', async () => {
    const x = await k.task();
    const old = await k.offerId('w2', x.id);
    await phones();
    expect((await k.decline('w1', x.id, 'busy', undefined, 'Был рядом: в подъезде пахнет газом')).status).toBe(200);
    const after = await k.get(x.id);
    expect(after).toMatchObject({ hazard: 'gas', status: 'new', dispatch: null });
    expect(after.version).toBeGreaterThan(x.version);
    expect(await k.pending(x.id)).toEqual([]);
    expect(await k.accept('w2', x.id, old)).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
    // В журнале — что названо, но не сам текст: в нём могут быть личные сведения.
    const [entry] = await declined(x.id);
    expect(entry).toMatchObject({ hazard: 'gas', dangers: ['gas'], reason: 'busy' });
    expect(JSON.stringify(entry)).not.toContain('подъезде');
    expect(toPeople(await phones())).toEqual(['chief:emergency', 'disp:emergency']);

    // Телефон прислал тот же отказ ещё раз — второй тревоги нет.
    expect((await k.decline('w1', x.id, 'busy', undefined, 'Был рядом: в подъезде пахнет газом')).status).toBe(200);
    expect(await declined(x.id)).toHaveLength(1);
    expect((await k.get(x.id)).version).toBe(after.version);
    await k.run(30);
    expect(await k.pending(x.id)).toEqual([]);
    expect(await open(x.id)).toEqual(['emergency']);

    await dismiss(x.id);
    await k.run();
    expect(await k.pending(x.id)).toEqual(['w1', 'w2']);
  });

  it('[3-распределение] обычное пояснение к отказу и отрицание опасности подбор не останавливают', async () => {
    for (const comment of ['Еду на другой конец города', 'Газом не пахнет, просто занят', undefined]) {
      const x = await k.task();
      expect((await k.decline('w1', x.id, 'busy', undefined, comment)).status).toBe(200);
      expect(await k.get(x.id)).toMatchObject({ hazard: null, dispatch: { state: 'offering' } });
      expect(await k.pending(x.id)).toEqual(['w2']);
      expect((await declined(x.id))[0]).not.toHaveProperty('dangers');
      await k.clear();
    }
  });
});
