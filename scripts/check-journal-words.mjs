// У каждого действия журнала есть слова в панели. Иначе человек увидит в «Журнале» общую фразу «Другое действие».
// Запуск: node scripts/check-journal-words.mjs <папка urbelyx/web>. Сначала слова сливают в панель, потом действие сюда.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const web = process.argv[2];
if (!web) {
  console.error('Укажите папку urbelyx/web');
  process.exit(1);
}
const load = (file) => import(pathToFileURL(resolve(file)).href);
const { JOURNAL_ACTIONS } = await load('src/modules/journal/service/actions.ts');
const { ACTION } = await load(`${web}/src/features/journal/words.ts`);
const silent = JOURNAL_ACTIONS.filter((a) => !ACTION[a]);
if (silent.length > 0) {
  console.error('Нет слов в панели (urbelyx/web, src/features/journal/words.ts) — добавьте их там и в приложении (JournalTexts.kt):');
  for (const a of silent) console.error(`  - ${a}`);
  process.exit(1);
}
console.log(`Слова журнала есть для всех действий (${JOURNAL_ACTIONS.length}).`);
