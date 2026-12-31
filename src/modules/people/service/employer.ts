// Где сотрудник оформлен (решение владельца 31.12.2026). Только отметка: заявки, смены и права от неё не зависят.
import type { PoolClient } from 'pg';
import { badRequest, conflict, forbidden } from '../../../http/errors.ts';
import { getPartner, partnerTitles } from '../../partners/index.ts';
import { scopeOf, type Principal } from '../../rights/index.ts';

/** Отметку ставит тот, кто оформляет сотрудников. Новой может быть только действующая организация из справочника. */
export async function checkEmployer(db: PoolClient, me: Principal, before: string | null, next: string | null | undefined): Promise<void> {
  if (next === undefined || next === before) return;
  if (!scopeOf(me, 'people.appoint')) throw forbidden();
  if (next === null) return;
  const org = await getPartner(db, next);
  if (!org) throw badRequest('Такой организации нет в справочнике');
  if (!org.active) throw conflict('Организация в архиве', 'employer_archived');
}

export interface Employer { id: string; title: string }

/** Названия одним запросом на весь список. */
export async function employersOf(db: PoolClient, list: { employerId: string | null }[]): Promise<(id: string | null) => Employer | null> {
  const titles = await partnerTitles(db, [...new Set(list.flatMap((p) => p.employerId ?? []))]);
  return (id) => (id && titles.has(id) ? { id, title: titles.get(id)! } : null);
}
