// Образцы расшифровки выполняются в отдельном потоке с ограничением времени: образец пишет человек,
// и неудачный (долгий перебор движка RegExp) не должен занимать основной поток ядра — тогда встали бы
// приём пачек и все запросы всех организаций. Поток останавливается по таймеру, уточнений тогда нет.
import { Worker } from 'node:worker_threads';

export interface HintRule {
  pattern: string;
  label: string;
  workTypeId: string | null;
}

export interface HintItem {
  text: string | null | undefined;
  workTypeId: string | null;
}

/** Код потока — единственное место, где образцы выполняются. Текст и образец: строчные, «ё» = «е». */
const WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
const norm = (t) => t.slice(0, 300).toLocaleLowerCase('ru-RU').replaceAll('ё', 'е').replace(/\\s+/gu, ' ')
  .trim().replace(/[.!?,;]+$/u, '').trim();
const rules = workerData.rules.map((r) => ({ re: new RegExp(r.pattern.replaceAll('ё', 'е').replaceAll('Ё', 'Е'), 'iu'),
  label: r.label, wt: r.workTypeId ? r.workTypeId.toLowerCase() : null }));
parentPort.postMessage(workerData.items.map((i) => {
  if (!i.text) return null;
  const t = norm(i.text);
  const first = rules.find((r) => r.re.test(t));
  if (!first) return null;
  // Правило другого вида работ, чем у обращения, — неоднозначно, без уточнения.
  return first.wt === null || first.wt === (i.workTypeId ? i.workTypeId.toLowerCase() : null) ? first.label : null;
}));
`;

export class HintTimeout extends Error {}

/** Уточнение для каждого текста по порядку; не уложились во время — HintTimeout. */
export function runHints(rules: HintRule[], items: HintItem[], timeoutMs = 2000): Promise<(string | null)[]> {
  if (rules.length === 0 || items.length === 0) return Promise.resolve(items.map(() => null));
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_CODE, { eval: true, workerData: { rules, items } });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new HintTimeout('Образцы расшифровки не уложились во время'));
    }, timeoutMs);
    worker.once('message', (labels: (string | null)[]) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(labels);
    });
    worker.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/** Тексты, на которых опасный образец перебирает дольше всего: длинные повторы букв и слов. */
const PROBES = [
  'а'.repeat(300), 'а'.repeat(40) + 'б', 'а'.repeat(300) + '!', 'теч '.repeat(75), 'теч '.repeat(75) + '!',
  'нет от '.repeat(43), 'аб'.repeat(150), 'аб'.repeat(150) + 'в', '#'.repeat(300),
];

/** Проверка образцов перед сохранением: прогон на «злых» текстах в потоке с ограничением времени. */
export async function probeRules(rules: HintRule[], timeoutMs = 1000): Promise<boolean> {
  try {
    await runHints(rules, PROBES.map((text) => ({ text, workTypeId: null })), timeoutMs);
    return true;
  } catch (e) {
    if (e instanceof HintTimeout) return false;
    throw e;
  }
}
