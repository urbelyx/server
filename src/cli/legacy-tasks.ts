// Перенос открытых заявок старой системы ИРКЦ в задачи ядра (тихо, см. modules/tasks/service/from-legacy.ts).
// node dist/cli/legacy-tasks.js import <orgId> <authorId> <файл.json> <папка старых фото>
// Файл — выгрузка migrate/old-irkc-tasks-export.sql (urbelyx/infra): { "items": [LegacyRequest, ...] }. В репозиторий не кладётся.
// Вывод — только номера, статусы и числа.
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readConfig } from '../config.ts';
import { createPool, withOrg } from '../db/pool.ts';
import { importLegacy, type LegacyRequest } from '../modules/tasks/index.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const [command, orgId, authorId, file, photosDir] = process.argv.slice(2);
if (command !== 'import' || !orgId || !UUID.test(orgId) || !authorId || !UUID.test(authorId) || !file || !photosDir) {
  process.stderr.write('Использование: legacy-tasks import <orgId> <authorId> <файл.json> <папка старых фото>\n');
  process.exit(2);
}
const { items } = JSON.parse(await readFile(file, 'utf8')) as { items: LegacyRequest[] };
const readPhoto = (name: string) => readFile(join(photosDir, basename(name))).catch(() => null);
const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  // Одна транзакция на весь перенос: сбой на любой заявке — не перенесено ничего (файлы снимков без строк в базе безвредны).
  const results = await withOrg(pool, orgId, async (db) => {
    const out = [];
    for (const r of items) out.push(await importLegacy(db, orgId, authorId, r, readPhoto));
    return out;
  });
  for (const r of results) {
    process.stdout.write(`${r.number}\t${r.outcome}\t№${r.taskNumber ?? '-'}\t${r.status}\tзаметок ${r.notes}\tфото ${r.photos}${r.photosSkipped ? `, не взято ${r.photosSkipped}` : ''}\n`);
  }
  const created = results.filter((r) => r.outcome === 'created');
  process.stdout.write(`Перенесено: ${created.length}, уже были: ${results.length - created.length}, отменены как тест: ${created.filter((r) => r.status === 'cancelled').length}\n`);
} finally {
  await pool.end();
}
