// Выдать или отозвать ключ подключения организации (агент учётной системы или бот мессенджера).
// node dist/cli/agent-key.js issue <orgId> <название> [messenger]   — печатает ключ один раз
// node dist/cli/agent-key.js revoke <orgId> <keyId>
import { readConfig } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { issueAgentKey, revokeAgent, type ConnectorRole } from '../modules/auth/index.ts';

const [command, orgId, arg, roleArg] = process.argv.slice(2);
const UUID = /^[0-9a-f-]{36}$/i;
const ROLES: ConnectorRole[] = ['agent', 'messenger'];
const role = (roleArg ?? 'agent') as ConnectorRole;
if (!['issue', 'revoke'].includes(command ?? '') || !orgId || !UUID.test(orgId) || !arg || !ROLES.includes(role)) {
  process.stderr.write('Использование: agent-key issue <orgId> <название> [agent|messenger] | agent-key revoke <orgId> <keyId>\n');
  process.exit(2);
}
const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  if (command === 'issue') {
    const { id, token } = await issueAgentKey(pool, orgId, arg, role);
    const who = role === 'messenger' ? 'бота мессенджера' : 'агента';
    process.stdout.write(`Ключ ${who} ${id}. Сохраните его в настройках сейчас — повторно он не показывается:\n${token}\n`);
  } else {
    process.stdout.write((await revokeAgent(pool, orgId, arg)) ? 'Ключ отозван\n' : 'Действующий ключ не найден\n');
  }
} finally {
  await pool.end();
}
