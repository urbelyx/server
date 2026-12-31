// Слова диспетчера в предложении (решение владельца 23.12): видны до принятия, сведений о жителе в них нет. Данные выдуманные.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';

const k = new Kit(['w1', 'w2']);
const NOTE = 'Капает кран на кухне, нужна прокладка';
const put = (who: string, id: string, note: string | null) => k.call(who, 'PUT', `/tasks/${id}/offer-note`, { note });
/** Опасности заявки и когда по ним последний раз понадобилось звать людей. */
const alerts = async (id: string) => (await k.t.admin.query(`select d.kind, d.alert_at from core.dangers d
  where exists (select 1 from core.danger_reports r where r.danger_id = d.id and r.task_id = $1) order by d.found_at`, [id])).rows;
const offer = async (who: string, id: string) => (await k.call(who, 'GET', '/me/offers')).body.items.find((o: { taskId: string }) => o.taskId === id);

beforeAll(async () => {
  if (!url) return;
  await k.start('Тест слова диспетчера');
  for (const w of k.names) await k.shift(w, -1, 10);
}, 60_000);
afterEach(async () => (url ? k.clear() : undefined));
afterAll(async () => k.t?.close());

describe.skipIf(!url)('слова диспетчера до принятия', () => {
  it('работник видит их в предложении, а текста жителя нет; убрали — не видит', async () => {
    const x = await k.task({ description: 'Секретный текст жителя' });
    expect((await offer('w1', x.id)).note).toBeNull();
    const res = await put('disp', x.id, ` ${NOTE} `);
    expect(res).toMatchObject({ status: 200, body: { offerNote: NOTE, version: x.version + 1 } });
    const seen = await offer('w1', x.id);
    expect(seen.note).toBe(NOTE);
    expect(JSON.stringify(seen)).not.toContain('Секретный');
    expect((await put('disp', x.id, null)).body.offerNote).toBeNull();
    expect((await offer('w1', x.id)).note).toBeNull();
  });

  it('можно написать сразу при создании; повтор того же текста ничего не меняет', async () => {
    const x = await k.task({ offerNote: NOTE });
    expect((await offer('w2', x.id)).note).toBe(NOTE);
    expect((await put('disp', x.id, NOTE)).body.version).toBe(x.version);
  });

  it('телефон и квартиру не принимаем, работнику писать нельзя, после принятия поздно', async () => {
    const x = await k.task();
    expect(await put('disp', x.id, 'Позвонить 8 900 000-00-00')).toMatchObject({ status: 400, body: { code: 'private_in_note' } });
    expect((await put('w1', x.id, NOTE)).status).toBeGreaterThanOrEqual(403);
    expect((await k.accept('w1', x.id)).status).toBe(200);
    expect(await put('disp', x.id, NOTE)).toMatchObject({ status: 409, body: { code: 'bad_status' } });
  });

  it('в истории видно, что написали, а текста в журнале нет', async () => {
    const x = await k.task();
    await put('disp', x.id, NOTE);
    const items = (await k.call('disp', 'GET', `/tasks/${x.id}/history`)).body.items as { action: string }[];
    expect(items.map((i) => i.action)).toContain('offer_note');
    const { rows } = await k.t.admin.query(`select details from audit.journal where object_id = $1`, [x.id]);
    expect(JSON.stringify(rows)).not.toContain('прокладка');
  });
});

describe.skipIf(!url)('опасность в словах диспетчера', () => {
  it('новая зовёт людей и останавливает подбор, пересказ известной второй раз не зовёт', async () => {
    const x = await k.task();
    expect((await put('disp', x.id, 'Запах газа на кухне')).body).toMatchObject({ emergency: true, hazard: 'gas' });
    expect(await offer('w1', x.id)).toBeUndefined();
    const called = await alerts(x.id);
    await put('disp', x.id, 'Запах газа, проверить плиту');
    expect(await alerts(x.id)).toEqual(called);
  });

  it('пересказ того, что уже написано в заявке, не зовёт заново', async () => {
    const x = await k.task({ description: 'Запах газа на кухне' });
    const called = await alerts(x.id);
    expect(called).toHaveLength(1);
    expect((await put('disp', x.id, 'Запах газа на кухне, взять прибор')).status).toBe(200);
    expect(await alerts(x.id)).toEqual(called);
    expect((await put('disp', x.id, 'Запах газа в подвале')).status).toBe(200);
    expect(await alerts(x.id)).not.toEqual(called);
  });

  it('названа при создании — заявка сразу аварийная', async () => {
    const x = await k.task({ offerNote: 'Искрит проводка в щитке' });
    expect(x.emergency).toBe(true);
  });
});
