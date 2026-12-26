import type { PoolClient } from 'pg';
import { badRequest, conflict, fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/partners.ts';

export type PartnerInput = Partial<Omit<repo.Partner, 'id' | 'contactCheckedAt'>> & { contactChecked?: boolean };

const text = (v: string | null | undefined) => v?.trim() || null;
const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Один раздел учётной системы — у одной организации, иначе хозяин дома неоднозначен. */
async function checkSections(db: PoolClient, id: string | null, sections: string[]): Promise<void> {
  const mine = new Set(sections.map(key));
  if (mine.has('')) throw badRequest('Пустой раздел учётной системы');
  for (const p of await repo.listPartners(db)) {
    const shared = p.id === id ? undefined : p.sections.find((s) => mine.has(key(s)));
    if (shared) throw conflict(`Раздел «${shared}» уже указан у организации «${p.title}»`, 'section_taken');
  }
}

async function save(db: PoolClient, me: Principal, before: repo.Partner | null, input: PartnerInput): Promise<repo.Partner> {
  const pick = (k: 'phone' | 'hours' | 'note') => (input[k] === undefined ? (before?.[k] ?? null) : text(input[k]));
  const p = {
    title: (input.title ?? before?.title ?? '').trim(), kinds: input.kinds ?? before?.kinds ?? [], phone: pick('phone'), hours: pick('hours'),
    note: pick('note'), sections: (input.sections ?? before?.sections ?? []).map((s) => s.trim()), active: input.active ?? before?.active ?? true,
  };
  if (!p.title) throw badRequest('Нужно название организации');
  if (input.contactChecked && !p.phone) throw badRequest('Нельзя отметить контакты проверенными без телефона');
  if (p.active) await checkSections(db, before?.id ?? null, p.sections);
  // Новый телефон или часы — проверять заново: старая отметка относилась к прежним.
  const moved = before !== null && (p.phone !== before.phone || p.hours !== before.hours);
  const checked = input.contactChecked ?? (moved ? false : undefined);
  const id = await repo.savePartner(db, { orgId: me.orgId, by: me.userId, id: before?.id ?? null }, p, checked)
    .catch((e) => Promise.reject(e?.code === '23505' ? conflict('Организация с таким названием уже есть', 'title_taken') : (fromDbError(e) ?? e)));
  // В журнал — только какие поля изменились, без телефона и заметок.
  const details = { fields: Object.keys(input).sort(), ...(checked === undefined ? {} : { contactChecked: checked }) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: before ? 'partners.updated' : 'partners.created', objectType: 'partner', objectId: id, details });
  return (await repo.getPartner(db, id))!;
}

export const create = (db: PoolClient, me: Principal, input: PartnerInput) => save(db, me, null, input);

export async function update(db: PoolClient, me: Principal, id: string, input: PartnerInput): Promise<repo.Partner> {
  const before = await repo.getPartner(db, id, true);
  if (!before) throw notFound();
  return save(db, me, before, input);
}

/** Контакты можно дать жителю: организация не в архиве, телефон есть и проверен. */
export const contactReady = (p: repo.Partner): boolean => p.active && p.phone !== null && p.contactCheckedAt !== null;
