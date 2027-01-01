// Житель пишет этаж и подъезд рядом с адресом: их номера — не номер дома (учебная смена 01.01.2027).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { housesInText } from '../index.ts';

let t: TestDb;
let orgId: string;
const inText = (text: string) => withOrg(t.appPool, orgId, async (db) => (await housesInText(db, text)).map((h) => h.addressText).sort());

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест этажа и подъезда');
  const token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  const items = ['2', '3', '15'].map((number) => ({ externalId: `h${number}`, address: { text: `ул. Выдуманная, ${number}`, street: 'Выдуманная', number }, active: true }));
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date(Date.now() - 60_000).toISOString(), items }, token);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('этаж и подъезд в словах жителя', () => {
  it.each([
    'Не горит лампочка в подъезде на 3 этаже, Выдуманная 15 кв 40',
    'Выдуманная 15, 2 подъезд, нет света',
    'Во 2-м подъезде на 3-ем этаже темно, Выдуманная 15',
    'Выдуманная 15 подъезд, 3 этаж',
    'Не горит свет, Выдуманная 15 подъезд',
    'Выдуманная 15, подъезд 2, этаж 3',
    '2 подъезд не горит свет, Выдуманная 15 этаж 3',
    'На 2 этаже нет света, Выдуманная 15 подъезд 3',
    'Выдуманная 15, 2 подъезд 3 этаж нет света',
    '3 этаж нет света Выдуманная 15 подъезд 2',
  ])('%s — дом 15 и без вопроса «какой из домов»', async (text) => {
    expect(await inText(text)).toEqual(['ул. Выдуманная, 15']);
  });
  it('неясно, где дом, а где подъезд, — дом молча не выбираем', async () => {
    expect(await inText('2 подъезд темно, Выдуманная 15 подъезд')).toEqual(['ул. Выдуманная, 15', 'ул. Выдуманная, 2']);
  });
  it('два дома на самом деле — бот по-прежнему спросит', async () => {
    expect(await inText('Нет воды на Выдуманная 3, Выдуманная 15, 2 этаж')).toEqual(['ул. Выдуманная, 15', 'ул. Выдуманная, 3']);
  });
});
