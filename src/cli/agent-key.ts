// Выдать или отозвать ключ агента подключений организации.
// node dist/cli/agent-key.js issue <orgId> <название>   — печатает ключ один раз
// node dist/cli/agent-key.js revoke <orgId> <keyId>
import { readConfig } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { issueAgentKey, revokeAgent } from '../modules/auth/index.ts';

const [command, orgId, arg] = process.argv.slice(2);
const UUID = /^[0-9a-f-]{36}$/i;
if (!['issue', 'revoke'].includes(command ?? '') || !orgId || !UUID.test(orgId) || !arg) {
  process.stderr.write('Использование: agent-key issue <orgId> <название> | agent-key revoke <orgId> <keyId>\n');
  process.exit(2);
}
const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  if (command === 'issue') {
    const { id, token } = await issueAgentKey(pool, orgId, arg);
    process.stdout.write(`Ключ агента ${id}. Сохраните его в настройках агента сейчас — повторно он не показывается:\n${token}\n`);
  } else {
    process.stdout.write((await revokeAgent(pool, orgId, arg)) ? 'Ключ отозван\n' : 'Действующий ключ не найден\n');
  }
} finally {
  await pool.end();
}
