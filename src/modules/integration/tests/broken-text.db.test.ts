// Нулевой символ в тексте: запись звонка и сообщение жителя принимаются без него, а не теряются. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/outages.ts';
import { Resident } from '../../../testing/resident.ts';
import { issueAgentKey } from '../../auth/index.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест битого текста');
});
afterAll(async () => k?.close());

describe.skipIf(!url)('нулевой символ в тексте', () => {
  it('[4-F4] запись звонка: заявка есть, опасность замечена', async () => {
    const { id, reply } = await k.phone('h1', 'Пахнет\u0000 газом', { externalId: 'zero' });
    expect(reply).toMatchObject({ created: 1, rejected: [] });
    expect((await k.sql(`select description, hazard from core.tasks where id = $1`, [id])).rows).toEqual([{ description: 'Пахнет газом', hazard: 'gas' }]);
  });

  it('[4-F4] сообщение жителя: принято и разобрано; «\\u0000», набранное словами, остаётся', async () => {
    const r = new Resident(k, (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token);
    expect(await r.text('Течёт\u0000 кран на кухне \\u0000')).not.toBe('');
    expect((await k.sql(`select state->'draft'->>'problem' as problem from channel.dialogs where org_id = $1`, [k.orgId])).rows).toEqual([{ problem: 'Течёт кран на кухне \\u0000' }]);
  });
});
