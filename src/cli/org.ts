// Организации на сервере. Запускать учёткой программы (DATABASE_URL), не суперпользователем.
// node dist/cli/org.js create --name <название> --admin-name <имя> --admin-login <логин> [--service <служба>] [--delivery manual|on_duty|via_master]
// node dist/cli/org.js list
import { parseArgs } from 'node:util';
import { readConfig } from '../config.ts';
import { createPool } from '../db/pool.ts';
import { bootstrapOrganization, listOrganizations } from '../modules/orgs/index.ts';
import type { DeliveryMode } from '../modules/services/index.ts';

const USAGE =
  'Использование:\n  org create --name <название> --admin-name <имя> --admin-login <логин> [--service <служба>] [--delivery manual|on_duty|via_master]\n  org list\n';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    'admin-name': { type: 'string' },
    'admin-login': { type: 'string' },
    service: { type: 'string' },
    delivery: { type: 'string' },
  },
});
const command = positionals[0];
if (command !== 'create' && command !== 'list') {
  process.stderr.write(USAGE);
  process.exit(2);
}
if (command === 'create' && (!values.name || !values['admin-name'] || !values['admin-login'])) {
  process.stderr.write(USAGE);
  process.exit(2);
}

const { databaseUrl } = readConfig();
if (!databaseUrl) throw new Error('Нет DATABASE_URL');
const pool = createPool(databaseUrl);
try {
  if (command === 'list') {
    for (const o of await listOrganizations(pool)) process.stdout.write(`${o.id}  ${o.name}\n`);
  } else {
    const r = await bootstrapOrganization(pool, {
      name: values.name!,
      adminName: values['admin-name']!,
      adminLogin: values['admin-login']!,
      serviceTitle: values.service,
      deliveryMode: values.delivery as DeliveryMode | undefined,
    });
    process.stdout.write(
      `Организация ${r.orgId}\nСлужба по умолчанию ${r.serviceId}\nАдминистратор: логин ${r.login}\n` +
        `Временный пароль (показывается один раз, при первом входе нужно сменить):\n${r.temporaryPassword}\n`,
    );
  }
} catch (err) {
  process.stderr.write(`Не удалось: ${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
