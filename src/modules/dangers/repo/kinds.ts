import type { Queryable } from '../../../db/pool.ts';

export interface DangerKindRow {
  code: string;
  title: string;
  /** Меньше — страшнее. */
  rank: number;
  /** О людях: в другом обращении это может быть другой человек. */
  aboutPeople: boolean;
}

/** Справочник видов от самой страшной опасности. */
export async function listKinds(db: Queryable): Promise<DangerKindRow[]> {
  const { rows } = await db.query<DangerKindRow>(`select code, title, rank, about_people as "aboutPeople" from core.danger_kinds order by rank`);
  return rows;
}
