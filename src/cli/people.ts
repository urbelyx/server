// Сотрудник в существующей организации с сервера (первое наполнение, проверочные учётки).
// node dist/cli/people.js add --org <id> --name <имя> --login <логин> --roles r1,r2 [--service <служба> --position worker|master|chief]
// node dist/cli/people.js reset --org <id> --login <логин>   — новый временный пароль, старые входы закрываются
// Временный пароль печатается один раз; при первом входе его нужно сменить.
import { parseArgs } from 'node:util';
import { readConfig } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { addPerson, resetPassword } from '../modules/orgs/index.ts';
import type { Position } from '../modules/rights/index.ts';

const USAGE =
  'Использование:\n  people add --org <id> --name <имя> --login <логин> --roles r1,r2 [--service <служба> --position worker|master|chief]\n' +
  '  people reset --org <id> --login <логин>\n';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    org: { type: 'string' }, name: { type: 'string' }, login: { type: 'string' }, roles: { type: 'string' },
    service: { type: 'string' }, position: { type: 'string' },
  },
});
const cmd = positionals[0];
const ok = cmd === 'add' ? values.org && values.name && values.login && values.roles : cmd === 'reset' && values.org && values.login;
if (!ok) {
  process.stderr.write(USAGE);
  process.exit(2);
}

const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  if (cmd === 'reset') {
    const r = await resetPassword(pool, values.org!, values.login!);
    process.stdout.write(`Сотрудник ${r.personId}\nЛогин ${values.login}\nВременный пароль (показывается один раз, при первом входе нужно сменить):\n${r.temporaryPassword}\n`);
  } else await add();
} catch (err) {
  process.stderr.write(`Не удалось: ${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}

async function add(): Promise<void> {
  const r = await addPerson(pool, {
    orgId: values.org!, name: values.name!, login: values.login!,
    roles: values.roles!.split(',').map((s) => s.trim()).filter(Boolean),
    service: values.service ? { title: values.service, position: (values.position ?? 'worker') as Position } : undefined,
  });
  process.stdout.write(
    `Сотрудник ${r.personId}\nСлужба ${r.serviceId ?? '—'}\nЛогин ${r.login}\n` +
      `Временный пароль (показывается один раз, при первом входе нужно сменить):\n${r.temporaryPassword}\n`,
  );
}
