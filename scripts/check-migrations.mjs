// Миграции только «добавляющие» (docs/release.md): старое не удаляется и не меняется.
// Ломающая миграция проходит только со строкой `-- breaking: approved <дата> <кто>`
// и только после отдельного OK владельца.
import { readdirSync, readFileSync } from 'node:fs';

const BREAKING = [
  /\bdrop\s+(table|column|schema|view|index|type|function|trigger)\b/i,
  /\brename\s+(to|column)\b/i,
  /\balter\s+column\s+\S+\s+(type|set\s+not\s+null)\b/i,
  /\btruncate\b/i,
  /\bdelete\s+from\b/i,
];
const NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

const errors = [];
const files = readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort();
files.forEach((file, i) => {
  if (!NAME.test(file)) errors.push(`${file}: имя вида 0001_что_делает.sql`);
  if (!file.startsWith(String(i + 1).padStart(4, '0'))) errors.push(`${file}: пропуск в номерах`);
  const sql = readFileSync(`migrations/${file}`, 'utf8');
  const approved = /^--\s*breaking:\s*approved\s+\S+/m.test(sql);
  const code = sql.replace(/--.*$/gm, '');
  for (const re of BREAKING) {
    if (re.test(code) && !approved) errors.push(`${file}: ломающее действие (${re.source})`);
  }
});
if (errors.length > 0) {
  console.error('Миграции:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`Миграции «добавляющие» (${files.length}).`);
