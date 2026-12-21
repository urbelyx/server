import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { importLegacy, type LegacyRequest } from '../service/from-legacy.ts';

// Перенос открытых заявок старой системы: тихо, без задвоения, тестовые — отменены.
let t: TestDb;
let orgId: string;
let author: string;
let photo: Buffer;

const request = (number: string, test = false): LegacyRequest => ({
  number, createdAt: '2026-11-01T05:00:00Z', status: 'in_progress', topic: 'Отопление', description: 'холодные батареи',
  address: 'ул. Выдуманная, д. 15, кв. 7', phone: '+79000000000', priority: 'normal', test,
  messages: [{ at: '2026-11-01T06:00:00Z', direction: 'resident', kind: 'message', body: 'всё ещё холодно' }],
  events: [{ at: '2026-11-01T05:00:00Z', action: 'created' }],
  reports: [], photos: [{ at: '2026-11-01T06:30:00Z', file: 'a.webp' }, { at: '2026-11-01T06:31:00Z', file: 'missing.jpg' }],
});

beforeAll(async () => {
  if (!url) return;
  process.env.PHOTOS_DIR = await mkdtemp(join(tmpdir(), 'legacy-photos-'));
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест переноса');
  await t.api.call('admin', 'POST', '/services', { title: 'Диспетчерская', deliveryMode: 'manual', isDefault: true });
  author = (await t.admin.query(`select id from core.people where org_id = $1 limit 1`, [orgId])).rows[0].id;
  photo = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#888' } }).webp().toBuffer();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('перенос старых заявок', () => {
  it('открытая — тихая новая задача с заметками и снимком; повтор не задваивает', async () => {
    const read = async (f: string) => (f === 'a.webp' ? photo : null);
    const first = await withOrg(t.appPool, orgId, (db) => importLegacy(db, orgId, author, request('A-1'), read));
    expect(first).toMatchObject({ outcome: 'created', status: 'new', notes: 2, photos: 1, photosSkipped: 1 });
    const again = await withOrg(t.appPool, orgId, (db) => importLegacy(db, orgId, author, request('A-1'), read));
    expect(again).toMatchObject({ outcome: 'exists', taskNumber: first.taskNumber });
    const { rows } = await t.admin.query(
      `select t.status, t.quiet, t.needs_attention, t.assignee_id, t.address->>'premise' as premise,
         (select count(*)::int from core.task_notes n where n.task_id = t.id) as notes,
         (select count(*)::int from core.task_photos p where p.task_id = t.id and p.content_type = 'image/jpeg') as photos,
         (select count(*)::int from channel.task_links l where l.task_id = t.id) as links
       from core.tasks t where t.org_id = $1 and t.source_external_id = 'irkc-legacy:A-1'`, [orgId]);
    expect(rows).toEqual([{ status: 'new', quiet: true, needs_attention: false, assignee_id: null, premise: '7', notes: 2, photos: 1, links: 0 }]);
  });

  it('тестовая — отменена с причиной «тест»', async () => {
    const r = await withOrg(t.appPool, orgId, (db) => importLegacy(db, orgId, author, request('A-2', true), async () => null));
    expect(r.status).toBe('cancelled');
    const { rows } = await t.admin.query(`select cancel_reason, closed_at is not null as closed from core.tasks where source_external_id = 'irkc-legacy:A-2'`);
    expect(rows[0]).toEqual({ cancel_reason: 'тест', closed: true });
  });
});
