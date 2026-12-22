// Свои дома организации (владелец 22.12.2026): бот предлагает жителю только дома своих разделов учётной системы.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { housesInText, ownSections, previewMerges, setOwnSections } from '../index.ts';

let t: TestDb;
let orgId: string;
const house = (externalId: string, text: string, number: string, street: string) =>
  ({ externalId, address: { text, street, number }, active: true });
const HOUSES = [
  house('own', 'Район 1, Участок 2, Горняков пр-кт, д.30', '30', 'Горняков пр-кт'),
  house('kom', 'Район 6 ООО "Комсервис", Участок 2, Горняков пр-кт, д.30', '30', 'Горняков пр-кт'),
  house('dop', 'Район 3, Участок 1, Кирова ул, д.32', '32', 'Кирова ул'),
  house('ural', 'Район 2, Участок 1, Кирова ул, д.32', '32', 'Кирова ул'),
  house('bash', 'Район 10 для БашРТС, Участок 1, Заки Валиди ул, д.40', '40', 'Заки Валиди ул'),
];
const inText = (text: string) => withOrg(t.appPool, orgId, async (db) => (await housesInText(db, text)).map((h) => h.addressText));

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест своих домов');
  const token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  const readAt = new Date(Date.now() - 60_000).toISOString();
  await t.api.raw('POST', '/integration/houses', {
    connector: 'accounting', readAt, items: HOUSES, full: true, fullEnd: true, fullStartedAt: readAt,
  }, token);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('свои дома организации', () => {
  it('без настройки бот видит все дома, как раньше', async () => {
    expect(await withOrg(t.appPool, orgId, (db) => ownSections(db))).toBeNull();
    expect(await inText('Горняков 30 течёт')).toHaveLength(2);
    expect(await inText('Заки Валиди 40')).toHaveLength(1);
  });

  it('«Район 1» и «Район 4»: только свои; «Район 10» не путается с «Район 1»', async () => {
    await withOrg(t.appPool, orgId, (db) => setOwnSections(db, orgId, ['Район 1', 'Район 4']));
    expect(await inText('Горняков 30 течёт')).toEqual(['Район 1, Участок 2, Горняков пр-кт, д.30']);
    expect(await inText('Кирова 32')).toEqual([]);
    expect(await inText('Заки Валиди 40')).toEqual([]);
  });

  it('склейка: главным становится свой объект', async () => {
    const { groups } = await withOrg(t.appPool, orgId, (db) => previewMerges(db));
    const g = groups.find((x) => x.key === 'горняков 30')!;
    expect(g.into.address.text).toMatch(/^Район 1,/);
  });

  it('снять настройку — снова все дома', async () => {
    await withOrg(t.appPool, orgId, (db) => setOwnSections(db, orgId, null));
    expect(await inText('Горняков 30 течёт')).toHaveLength(2);
  });
});
