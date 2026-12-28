import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'photos-'));
let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

const tokenOf = async (who: string) => {
  await call(who, 'GET', '/me');
  return (t.api as unknown as { tokens: Map<string, string> }).tokens.get(who)!;
};

async function upload(who: string, taskId: string | undefined, bytes: Buffer, type = 'image/jpeg') {
  const res = await t.api.app.inject({
    method: 'POST', url: `/tasks/${taskId}/photos`, payload: bytes,
    headers: { authorization: `Bearer ${await tokenOf(who)}`, 'content-type': type },
  });
  return { status: res.statusCode, body: res.json() };
}

const JPEG = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 8]), Buffer.from('Exif\0\0'), Buffer.from([0xff, 0xda, 0, 4, 0, 0, n, 0xff, 0xd9])]);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест фото');
  ids.svc = (await call('admin', 'POST', '/services', { title: 'ЖЭУ фото', deliveryMode: 'manual' })).body.id;
  ids.w = await person('pw', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  await person('pw2', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  await person('pd', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'photo', title: 'Течь', dueMinutes: 120, serviceId: ids.svc })).body.id;
  ids.task = (await call('pd', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Фото, 1' } })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('фото к задаче', () => {
  it('до назначения заявка закрыта (404); исполнитель прикладывает, EXIF вырезан, число фото в задаче', async () => {
    expect((await upload('pw', ids.task, JPEG(1))).status).toBe(404);
    expect((await call('pd', 'POST', `/tasks/${ids.task}/assign`, { assigneeId: ids.w })).status).toBe(200);
    const r = await upload('pw', ids.task, JPEG(1));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ taskId: ids.task, authorId: ids.w, contentType: 'image/jpeg', authorName: 'Тест pw' });
    const file = await t.api.app.inject({ method: 'GET', url: `/tasks/${ids.task}/photos/${r.body.id}`, headers: { authorization: `Bearer ${await tokenOf('pd')}` } });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.rawPayload.includes(Buffer.from('Exif'))).toBe(false);
    expect((await call('pd', 'GET', `/tasks/${ids.task}`)).body.photoCount).toBe(1);
    expect((await call('pd', 'GET', `/tasks/${ids.task}/photos`)).body).toMatchObject({ limit: 10, items: [{ id: r.body.id }] });
  });

  it('чужой работник не видит задачу; диспетчер не прикладывает; не тот файл — 415', async () => {
    expect((await upload('pw2', ids.task, JPEG(2))).status).toBe(404);
    expect((await upload('pd', ids.task, JPEG(2))).status).toBe(403);
    const fake = await upload('pw', ids.task, Buffer.from('<svg onload=1>'), 'image/png');
    expect(fake.body).toMatchObject({ code: 'unsupported_media_type' });
    expect((await upload('pw', ids.task, JPEG(2), 'text/plain')).body).toMatchObject({ code: 'unsupported_media_type' });
  });

  it('не больше 10; убрать своё фото можно, после выполнения — нельзя', async () => {
    let last = '';
    for (let i = 0; i < 9; i++) last = (await upload('pw', ids.task, JPEG(10 + i))).body.id;
    const over = await upload('pw', ids.task, JPEG(30));
    expect(over).toMatchObject({ status: 409, body: { code: 'photo_limit' } });
    expect((await call('pw', 'DELETE', `/tasks/${ids.task}/photos/${last}`)).status).toBe(204);
    expect((await call('pd', 'GET', `/tasks/${ids.task}`)).body.photoCount).toBe(9);
    await call('pw', 'POST', `/tasks/${ids.task}/complete`, { note: 'Готово' });
    expect((await upload('pw', ids.task, JPEG(40))).body.code).toBe('bad_status');
    const files = readdirSync(join(process.env.PHOTOS_DIR!), { recursive: true }).filter((f) => String(f).endsWith('.jpg'));
    expect(files).toHaveLength(9);
  });
});

describe.skipIf(!url)('уменьшенная копия', () => {
  it('size=small: JPEG не больше 480 точек, без сведений о съёмке', async () => {
    const big = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#88aacc' } })
      .jpeg().withMetadata({ exif: { IFD0: { Make: 'Test camera' } } }).toBuffer();
    const task = (await call('pd', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Фото, 2' } })).body.id;
    await call('pd', 'POST', `/tasks/${task}/assign`, { assigneeId: ids.w });
    const r = await upload('pw', task, big);
    expect(r.status).toBe(201);
    const get = async () => t.api.app.inject({
      method: 'GET', url: `/tasks/${task}/photos/${r.body.id}?size=small`, headers: { authorization: `Bearer ${await tokenOf('pd')}` },
    });
    const first = await get();
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('image/jpeg');
    const meta = await sharp(first.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([480, 360]);
    expect(meta.exif).toBeUndefined();
    expect((await get()).rawPayload.equals(first.rawPayload)).toBe(true);
  });
});
