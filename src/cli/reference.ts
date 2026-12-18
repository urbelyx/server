// Загрузить справку бота организации из файла (темы с ответами). Файл с телефонами организации — вне репозитория.
// node dist/cli/reference.js import <orgId> <файл.json>
// Файл: { "topics": [ { "code", "title", "hint", "answer", "buttons", "status" } ] }
import { readFileSync } from 'node:fs';
import { readConfig } from '../config.ts';
import { createPool, withOrg } from '../db/pool.ts';
import { saveTopic } from '../modules/reference/index.ts';

type TopicFile = { topics: { code: string; title: string; hint?: string | null; answer?: string | null; buttons?: string[]; status: 'draft' | 'agreed' | 'off' }[] };

const [command, orgId, file] = process.argv.slice(2);
if (command !== 'import' || !orgId || !/^[0-9a-f-]{36}$/i.test(orgId) || !file) {
  process.stderr.write('Использование: reference import <orgId> <файл.json>\n');
  process.exit(2);
}
const data = JSON.parse(readFileSync(file, 'utf8')) as TopicFile;
const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  const count = await withOrg(pool, orgId, async (db) => {
    for (const t of data.topics) {
      await saveTopic(db, orgId, null, t.code, { title: t.title, hint: t.hint ?? null, answer: t.answer ?? null, buttons: t.buttons ?? [], status: t.status });
    }
    return data.topics.length;
  });
  process.stdout.write(`Загружено тем: ${count}\n`);
} finally {
  await pool.end();
}
