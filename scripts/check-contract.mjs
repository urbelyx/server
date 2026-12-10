// Копия договора в contract/ совпадает с договором, собранным из api на коммите из contract/source.json.
// Запуск: node scripts/check-contract.mjs <папка dist собранного api>
import { readFileSync } from 'node:fs';

const dist = process.argv[2];
if (!dist) {
  console.error('Укажите папку dist собранного api');
  process.exit(1);
}
const differ = ['openapi.json', 'rights.json'].filter((f) => {
  const ours = JSON.stringify(JSON.parse(readFileSync(`contract/${f}`, 'utf8')));
  const theirs = JSON.stringify(JSON.parse(readFileSync(`${dist}/${f}`, 'utf8')));
  return ours !== theirs;
});
if (differ.length > 0) {
  console.error(`Копия договора расходится с api: ${differ.join(', ')}. Выполните npm run contract:sync -- ../api/dist`);
  process.exit(1);
}
console.log('Копия договора совпадает с api.');
