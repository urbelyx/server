// Перенос домов в реестр (миграция 0012) на отдельной базе: 0001–0011, выдуманные данные, затем 0012.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../db/migrate.ts';
import { url } from '../../../testing/db.ts';

const REGISTRY = '0012_house_registry.sql';
const name = `mig_houses_${process.pid}`;
let root: pg.Pool;
let db: pg.Pool;
let dir: string;

/** Копировать миграции до реестра домов (или включая его). */
function stage(withRegistry: boolean): void {
  for (const f of readdirSync('migrations').filter((m) => m.endsWith('.sql')).sort()) {
    if (f > REGISTRY || (f === REGISTRY && !withRegistry)) continue;
    copyFileSync(resolve('migrations', f), join(dir, f));
  }
}

async function seed(): Promise<{ org: string; houses: string[] }> {
  const org = (await db.query(`insert into core.organizations (name) values ('Перенос') returning id`)).rows[0].id;
  const houses: string[] = [];
  const rows: [string, string, boolean][] = [['1', 'ул. Лесная, д. 7', true], ['2', 'ул. Лесная, д. 9', true], ['3', 'ул. Лесная, д. 9', false]];
  for (const [ext, text, active] of rows) {
    const r = await db.query(
      `insert into integration.houses (org_id, connector, external_id, address, active, read_at, address_norm, address_tokens)
       values ($1, 'accounting', $2, $3, $4, now(), $5, $6) returning id`,
      [org, ext, { text }, active, text.toLowerCase(), ['лесная', text.slice(-1)]],
    );
    houses.push(r.rows[0].id);
  }
  const svc = (await db.query(`insert into core.services (org_id, title, delivery_mode) values ($1, 'ЖЭУ', 'manual') returning id`, [org])).rows[0].id;
  for (const h of [houses[0], houses[1], null]) {
    await db.query(
      `insert into core.tasks (org_id, title, address, service_id, status, source_kind, due_at)
       values ($1, 'Течь', $2, $3, 'new', 'manual', now() + interval '1 hour')`,
      [org, h ? { text: 'x', houseId: h } : { text: 'x' }, svc],
    );
  }
  await db.query(
    `insert into core.house_notices (org_id, house_id, address_text, title, source_kind, received_at)
     values ($1, $2, 'x', 'Отключение', 'manual', now())`,
    [org, houses[2]],
  );
  return { org, houses };
}

beforeAll(async () => {
  if (!url) return;
  root = new pg.Pool({ connectionString: url });
  await root.query(`drop database if exists ${name}`);
  await root.query(`create database ${name}`);
  const u = new URL(url);
  u.pathname = `/${name}`;
  db = new pg.Pool({ connectionString: u.toString() });
  dir = mkdtempSync(join(tmpdir(), 'mig-'));
});
afterAll(async () => {
  await db?.end();
  if (root) {
    await root.query(`drop database if exists ${name}`);
    await root.end();
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!url)('миграция реестра домов', () => {
  it('дома сохраняют UUID, связи задач и оповещений не теряются', async () => {
    stage(false);
    await migrate(db, dir);
    const { houses } = await seed();
    stage(true);
    expect(await migrate(db, dir)).toEqual([REGISTRY]);

    const moved = await db.query(`select id, active from core.houses order by id`);
    expect(moved.rows.map((r) => r.id)).toEqual([...houses].sort());
    expect(moved.rows.filter((r) => !r.active)).toHaveLength(1);
    const links = await db.query(`select house_id, is_primary from core.house_links`);
    expect(links.rows).toHaveLength(3);
    expect(links.rows.every((l) => l.is_primary)).toBe(true);

    const tasks = await db.query(`select house_id, address->>'houseId' as h from core.tasks order by house_id nulls last`);
    expect(tasks.rows.map((r) => r.house_id)).toEqual([...[houses[0], houses[1]].sort(), null]);
    expect(tasks.rows.every((r) => r.house_id === r.h || (r.house_id === null && r.h === null))).toBe(true);
  });

  it('после переноса база не пускает задачу с несуществующим домом', async () => {
    const t = (await db.query(`select org_id, service_id from core.tasks limit 1`)).rows[0];
    await expect(db.query(
      `insert into core.tasks (org_id, title, address, service_id, status, source_kind, due_at)
       values ($1, 'Течь', $2, $3, 'new', 'manual', now())`,
      [t.org_id, { text: 'x', houseId: '00000000-0000-4000-8000-000000000000' }, t.service_id],
    )).rejects.toThrow(/tasks_house_fk/);
  });
});
