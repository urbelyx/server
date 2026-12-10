// Обновляет договор в contract/ из собранного api: node scripts/sync-contract.mjs ../api/dist
import { copyFileSync, readFileSync } from 'node:fs';

const from = process.argv[2];
if (!from) {
  console.error('Укажите папку dist собранного api: npm run contract:sync -- ../api/dist');
  process.exit(1);
}
for (const f of ['openapi.json', 'rights.json']) copyFileSync(`${from}/${f}`, `contract/${f}`);
const { contract } = JSON.parse(readFileSync('contract/rights.json', 'utf8'));
console.log(`Договор обновлён до версии ${contract}.`);
