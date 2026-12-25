// Прогнать свой набор сообщений через настоящее ядро: npm run danger:check -- файл.tsv [--show]. Описание — README рядом.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file || !existsSync(file)) {
  console.error('Укажите файл: npm run danger:check -- файл.tsv (или .jsonl)');
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error('Нужна пустая база: DATABASE_URL=postgres://… npm run danger:check -- файл.tsv');
  process.exit(2);
}
const out = join(mkdtempSync(join(tmpdir(), 'danger-check-')), 'report.txt');
const env = { ...process.env, DANGER_SET: resolve(file), DANGER_REPORT: out, DANGER_SHOW: args.includes('--show') ? '1' : '' };
const run = spawnSync('npx', ['vitest', 'run', 'src/modules/signals/tests/own-set.db.test.ts'], { env, encoding: 'utf8' });
if (!existsSync(out)) {
  console.error(run.stdout, run.stderr);
  process.exit(1);
}
console.log(readFileSync(out, 'utf8'));
