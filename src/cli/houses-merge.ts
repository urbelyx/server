// Склейка домов: один физический дом, заведённый в учётной системе несколькими объектами (сверка 22.12.2026).
// node dist/cli/houses-merge.js preview <orgId> [--with-disputed]          — пробный прогон, ничего не пишет
// node dist/cli/houses-merge.js apply <orgId> [--with-disputed] [--key "улица номер" ...]  — склейка одной транзакцией
// node dist/cli/houses-merge.js undo <orgId> <batchId>                     — откат пакета склеек
// node dist/cli/houses-merge.js retokenize <orgId> [--write]               — пересчитать слова адресов копии
// node dist/cli/houses-merge.js scope <orgId> [--section "Район 1" ...] [--ignore "Район 3" ...] [--foreign-to-dispatcher on|off] [--clear]
//   — свои разделы, разделы без смысла для принадлежности, запрет отдавать обычные заявки чужих домов в участки (по умолчанию off)
// Запускать учёткой программы (DATABASE_URL). Вывод — номера домов, слова адреса и числа, без данных жителей.
import { parseArgs } from 'node:util';
import type pg from 'pg';
import { readConfig } from '../config.ts';
import { createPool, withOrg } from '../db/pool.ts';
import { applyMerges, houseScope, previewMerges, setOwnSections, setScopeRules, undoMerges, type MergeGroup } from '../modules/houses/index.ts';
import { retokenizeHouses } from '../modules/integration/index.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    'with-disputed': { type: 'boolean' }, key: { type: 'string', multiple: true }, write: { type: 'boolean' },
    section: { type: 'string', multiple: true }, clear: { type: 'boolean' },
    ignore: { type: 'string', multiple: true }, 'foreign-to-dispatcher': { type: 'string' },
  },
});
const [command, orgId, batchId] = positionals;
const ok = orgId && UUID.test(orgId) && ['preview', 'apply', 'undo', 'retokenize', 'scope'].includes(command ?? '');
if (!ok || (command === 'undo' && !(batchId && UUID.test(batchId)))) {
  process.stderr.write('Использование: houses-merge preview|apply|retokenize <orgId> [--with-disputed] [--key ...] [--write]\n'
    + '               houses-merge undo <orgId> <batchId>\n'
    + '               houses-merge scope <orgId> [--section "Район 1" ...] [--ignore "Район 3" ...] [--foreign-to-dispatcher on|off] [--clear]\n');
  process.exit(2);
}
const out = (s: string) => process.stdout.write(`${s}\n`);

/** Только чтение: транзакция откатывается в любом случае. */
async function readOnly<T>(pool: pg.Pool, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin transaction read only');
    await client.query(`select set_config('app.org_id', $1, true)`, [orgId]);
    return await fn(client);
  } finally {
    await client.query('rollback');
    client.release();
  }
}

function printGroup(g: MergeGroup): void {
  out([g.key, g.disputes.join(',') || 'ok', `главный ${g.into.id}`, `склеить ${g.from.map((f) => f.id).join(' ')}`,
    `не исп. ${g.unused}`, `задач перенести ${g.from.reduce((n, f) => n + f.tasks, 0)}`].join('\t'));
}

const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  if (command === 'preview') {
    const { groups, summary } = await readOnly(pool, (db) => previewMerges(db, values['with-disputed']));
    for (const g of groups) printGroup(g);
    out(`Домов было ${summary.housesBefore} → станет ${summary.housesAfter}; групп ${summary.groups}`
      + ` (без спора ${summary.safeGroups}, спорных ${summary.disputedGroups}); склеить домов ${summary.housesMerged}, перенести задач ${summary.tasksMoved}`);
  } else if (command === 'scope') {
    if (values.clear || values.section?.length) {
      const sections = values.clear ? null : values.section!.map((x) => x.trim()).filter(Boolean);
      await withOrg(pool, orgId!, (db) => setOwnSections(db, orgId!, sections));
    }
    const block = values['foreign-to-dispatcher'];
    if (block !== undefined && block !== 'on' && block !== 'off') throw new Error('--foreign-to-dispatcher: on или off');
    if (!values.clear && (values.ignore || block)) {
      const rules = { ignored: values.ignore?.map((x) => x.trim()).filter(Boolean), foreignToDispatcher: block ? block === 'on' : undefined };
      if (!(await withOrg(pool, orgId!, (db) => setScopeRules(db, orgId!, rules)))) throw new Error('Сначала задайте свои разделы: --section');
    }
    const now = await readOnly(pool, (db) => houseScope(db));
    out(now ? `Свои разделы: ${now.own.join('; ')}\nНе учитываются: ${now.ignored.join('; ') || 'нет'}\n`
      + `Обычные заявки чужих домов диспетчеру: ${now.foreignToDispatcher ? 'включено' : 'выключено'}` : 'Свои разделы не заданы: бот предлагает все дома');
  } else if (command === 'retokenize') {
    const r = values.write
      ? await withOrg(pool, orgId!, (db) => retokenizeHouses(db, orgId!, true))
      : await readOnly(pool, (db) => retokenizeHouses(db, orgId!, false));
    out(`${values.write ? 'Пересчитано' : 'Будет пересчитано'} домов копии: ${r.changed}`);
  } else if (command === 'apply') {
    const r = await withOrg(pool, orgId!, (db) => applyMerges(db, orgId!, { withDisputed: values['with-disputed'], keys: values.key }));
    out(`Склеено: групп ${r.groups}, домов ${r.houses}, задач перенесено ${r.tasks}. Пакет для отката: ${r.batchId}`);
  } else {
    const r = await withOrg(pool, orgId!, (db) => undoMerges(db, orgId!, batchId!));
    out(`Откат: домов ${r.houses}, задач возвращено ${r.tasks}`);
  }
} finally {
  await pool.end();
}
