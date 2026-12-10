// Обновляет договор в contract/ из собранного api: node scripts/sync-contract.mjs ../api/dist
// Номер коммита api записывается в contract/source.json — по нему CI сверяет копию с договором.
import { execSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const from = process.argv[2];
if (!from) {
  console.error('Укажите папку dist собранного api: npm run contract:sync -- ../api/dist');
  process.exit(1);
}
for (const f of ['openapi.json', 'rights.json']) copyFileSync(`${from}/${f}`, `contract/${f}`);
const { contract } = JSON.parse(readFileSync('contract/rights.json', 'utf8'));
console.log(`Договор обновлён до версии ${contract}.`);
const commit = execSync('git rev-parse HEAD', { cwd: `${from}/..`, encoding: 'utf8' }).trim();
writeFileSync('contract/source.json', `${JSON.stringify({ repository: 'urbelyx/api', commit }, null, 2)}\n`);
console.log(`Источник: urbelyx/api ${commit}. Коммит api должен быть отправлен в GitHub.`);
