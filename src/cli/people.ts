// Сотрудник в существующей организации с сервера (первое наполнение, проверочные учётки).
// node dist/cli/people.js add --org <id> --name <имя> --login <логин> --roles r1,r2 [--service <служба> --position worker|master|chief]
// Временный пароль печатается один раз; при первом входе его нужно сменить.
import { parseArgs } from 'node:util';
import { readConfig } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { addPerson } from '../modules/orgs/index.ts';
import type { Position } from '../modules/rights/index.ts';

const USAGE =
  'Использование:\n  people add --org <id> --name <имя> --login <логин> --roles r1,r2 [--service <служба> --position worker|master|chief]\n';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    org: { type: 'string' }, name: { type: 'string' }, login: { type: 'string' }, roles: { type: 'string' },
    service: { type: 'string' }, position: { type: 'string' },
  },
});
if (positionals[0] !== 'add' || !values.org || !values.name || !values.login || !values.roles) {
  process.stderr.write(USAGE);
  process.exit(2);
}

const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  const r = await addPerson(pool, {
    orgId: values.org!, name: values.name!, login: values.login!,
    roles: values.roles!.split(',').map((s) => s.trim()).filter(Boolean),
    service: values.service ? { title: values.service, position: (values.position ?? 'worker') as Position } : undefined,
  });
  process.stdout.write(
    `Сотрудник ${r.personId}\nСлужба ${r.serviceId ?? '—'}\nЛогин ${r.login}\n` +
      `Временный пароль (показывается один раз, при первом входе нужно сменить):\n${r.temporaryPassword}\n`,
  );
} catch (err) {
  process.stderr.write(`Не удалось: ${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
