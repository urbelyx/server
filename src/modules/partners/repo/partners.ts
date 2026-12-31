// Справочник организаций (core.partner_orgs): обслуживающие и подрядчики вместе.
import type { Queryable } from '../../../db/pool.ts';

export type PartnerKind = 'management' | 'maintenance' | 'supply' | 'billing' | 'contractor' | 'other';

export interface Partner {
  id: string;
  title: string;
  kinds: PartnerKind[];
  phone: string | null;
  hours: string | null;
  note: string | null;
  sections: string[];
  /** Пусто — телефон не проверен, жителям не даётся. */
  contactCheckedAt: string | null;
  active: boolean;
}

const COLS = `id, title, kinds, phone, hours, note, sections, contact_checked_at as "contactCheckedAt", active`;

export async function listPartners(db: Queryable, f: { kind?: PartnerKind; archived?: boolean } = {}): Promise<Partner[]> {
  const { rows } = await db.query<Partner>(
    `select ${COLS} from core.partner_orgs where active = $1 and ($2::text is null or $2 = any(kinds)) order by lower(title), id`,
    [!f.archived, f.kind ?? null],
  );
  return rows;
}

export async function getPartner(db: Queryable, id: string, lock = false): Promise<Partner | null> {
  const { rows } = await db.query<Partner>(`select ${COLS} from core.partner_orgs where id = $1${lock ? ' for update' : ''}`, [id]);
  return rows[0] ?? null;
}

/** Названия по номерам, архивные тоже: старая ссылка должна читаться. */
export async function partnerTitles(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await db.query<{ id: string; title: string }>('select id, title from core.partner_orgs where id = any($1::uuid[])', [ids]);
  return new Map(rows.map((r) => [r.id, r.title]));
}

export type PartnerFields = Omit<Partner, 'id' | 'contactCheckedAt'>;

/** checked: true — телефон проверен сейчас, false — отметка снята, undefined — прежняя. */
export async function savePartner(db: Queryable, w: { orgId: string; by: string; id: string | null }, p: PartnerFields, checked?: boolean): Promise<string> {
  const values = [p.title, p.kinds, p.phone, p.hours, p.note, p.sections, p.active, checked ?? null, w.by];
  const at = `case when $8::boolean then now() when $8 is null then contact_checked_at end`;
  const by = `case when $8::boolean then $9::uuid when $8 is null then contact_checked_by end`;
  const { rows } = w.id
    ? await db.query<{ id: string }>(
        `update core.partner_orgs set title = $1, kinds = $2, phone = $3, hours = $4, note = $5, sections = $6, active = $7,
           contact_checked_at = ${at}, contact_checked_by = ${by}, updated_at = now() where id = $10 returning id`, [...values, w.id])
    : await db.query<{ id: string }>(
        `insert into core.partner_orgs (title, kinds, phone, hours, note, sections, active, contact_checked_at, contact_checked_by, org_id)
         values ($1, $2, $3, $4, $5, $6, $7, case when $8::boolean then now() end, case when $8::boolean then $9::uuid end, $10) returning id`,
        [...values, w.orgId]);
  return rows[0]!.id;
}
