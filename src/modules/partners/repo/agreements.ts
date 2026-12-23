// Договорённости с организациями (core.service_agreements): кто, какие дома, какие работы и с какого по какое число.
import type { Queryable } from '../../../db/pool.ts';

const TODAY = `(now() at time zone '${process.env.ORG_TIME_ZONE ?? 'Asia/Yekaterinburg'}')::date`;

export interface Agreement {
  id: string;
  /** null — наша организация: наша служба на своих домах. */
  partnerId: string | null;
  partnerTitle: string | null;
  performer: 'us' | 'partner';
  serviceId: string | null;
  houses: 'partner' | 'own' | 'listed';
  houseIds: string[];
  workTypeIds: string[] | null;
  emergencyOnly: boolean;
  handoverAllowed: boolean;
  basis: string;
  validFrom: string;
  validTo: string | null;
}

const SELECT = `select a.id, a.partner_id as "partnerId", p.title as "partnerTitle", a.performer, a.service_id as "serviceId", a.houses,
  a.house_ids as "houseIds", a.work_type_ids as "workTypeIds", a.emergency_only as "emergencyOnly",
  a.handover_allowed as "handoverAllowed", a.basis, to_char(a.valid_from, 'YYYY-MM-DD') as "validFrom",
  to_char(a.valid_to, 'YYYY-MM-DD') as "validTo"
  from core.service_agreements a left join core.partner_orgs p on p.id = a.partner_id`;

/** Новые сверху. current — только действующие сегодня и только с организациями не из архива. */
export async function listAgreements(db: Queryable, f: { partnerId?: string; current?: boolean } = {}): Promise<Agreement[]> {
  const { rows } = await db.query<Agreement>(
    `${SELECT} where ($1::uuid is null or a.partner_id = $1)
       and (not $2::boolean or ((p.id is null or p.active) and a.valid_from <= ${TODAY} and (a.valid_to is null or a.valid_to >= ${TODAY})))
     order by a.valid_from desc, a.created_at desc, a.id`,
    [f.partnerId ?? null, f.current ?? false],
  );
  return rows;
}

export async function getAgreement(db: Queryable, id: string): Promise<Agreement | null> {
  const { rows } = await db.query<Agreement>(`${SELECT} where a.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function insertAgreement(
  db: Queryable, orgId: string, by: string, a: Omit<Agreement, 'id' | 'partnerTitle'>,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.service_agreements (org_id, partner_id, performer, service_id, houses, house_ids, work_type_ids, emergency_only,
       handover_allowed, basis, valid_from, valid_to, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
    [orgId, a.partnerId, a.performer, a.serviceId, a.houses, a.houseIds, a.workTypeIds, a.emergencyOnly, a.handoverAllowed,
      a.basis, a.validFrom, a.validTo, by],
  );
  return rows[0]!.id;
}

/** Закончить; уже законченную раньше этой даты не продлевает. */
export async function endAgreement(db: Queryable, id: string, validTo: string, by: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.service_agreements set valid_to = $2, ended_by = $3
     where id = $1 and valid_from <= $2::date and (valid_to is null or valid_to >= $2::date)`,
    [id, validTo, by],
  );
  return (rowCount ?? 0) > 0;
}

/** Сколько номеров из списка есть в своей организации (массивы без внешнего ключа проверяются при записи). */
export async function countKnown(db: Queryable, table: 'houses' | 'work_types', ids: string[]): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from core.${table} where id = any($1::uuid[])`, [ids]);
  return rows[0]!.n;
}
