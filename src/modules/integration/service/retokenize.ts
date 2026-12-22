// Пересчёт слов адреса в копии домов по текущим правилам (после правки разбора адреса).
// Обычно слова пересчитываются при ночном чтении, но неизменённые дома учётная система может не присылать.
import type { PoolClient } from 'pg';
import { houseTokens, normalizeAddress, syncHousesFrom } from '../../houses/index.ts';

type Address = { text: string; street?: string | null; number?: string | null };

export async function retokenizeHouses(db: PoolClient, orgId: string, write: boolean): Promise<{ changed: number }> {
  const { rows } = await db.query<{ id: string; connector: string; address: Address; norm: string | null; tokens: string[] | null }>(
    `select id, connector, address, address_norm as norm, address_tokens as tokens from integration.houses where org_id = $1`,
    [orgId],
  );
  const changed = rows
    .map((r) => ({ ...r, newNorm: normalizeAddress(r.address.text), newTokens: houseTokens(r.address) }))
    .filter((r) => r.newNorm !== r.norm || JSON.stringify(r.newTokens) !== JSON.stringify(r.tokens ?? []));
  if (!write) return { changed: changed.length };
  for (const r of changed) {
    await db.query(`update integration.houses set address_norm = $2, address_tokens = $3, updated_at = now() where id = $1`,
      [r.id, r.newNorm, r.newTokens]);
  }
  for (const connector of new Set(changed.map((r) => r.connector))) await syncHousesFrom(db, orgId, connector);
  return { changed: changed.length };
}
