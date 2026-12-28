// Кто вправе оформлять сотрудников и выдавать роли (решения владельца 23.12, договор 0.36.0).
import { loadContract } from '../../../contract/index.ts';
import { forbidden, HttpError } from '../../../http/errors.ts';
import { grantsForRoles, isPrivileged, scopeOf, type Principal } from '../../rights/index.ts';
import type { Membership, Person } from '../repo/people.ts';

export interface Appointment {
  roles?: string[];
  memberships?: Membership[];
  active?: boolean;
}

const denied = (code: string, message: string) => new HttpError(403, code, message);
const byService = (list: Membership[]) => list.map((m) => `${m.serviceId}:${m.position}`).sort().join();
const sorted = (list: string[]) => [...list].sort().join();

export function checkKnownRoles(roles: string[]): void {
  const known = new Set(loadContract().roles.map((r) => r.code));
  const unknown = roles.filter((r) => !known.has(r));
  if (unknown.length > 0) throw new HttpError(400, 'bad_request', `Неизвестные роли: ${unknown.join(', ')}`);
}

/**
 * Чью учётку можно вести (пароль, входы, телефоны). Особые роли — только people.privileged.
 * С охватом «служба» — только тех, у кого нет прав на всю организацию и на ведение сотрудников:
 * иначе начальник, сменив пароль, вошёл бы с правами шире своих.
 */
export function ensureMayManage(me: Principal, person: Pick<Person, 'roles'>): void {
  if (person.roles.some(isPrivileged) && !scopeOf(me, 'people.privileged')) {
    throw denied('privileged_person', 'Этого сотрудника ведёт только администратор');
  }
  if (scopeOf(me, 'people.manage') === 'org') return;
  if (grantsForRoles(person.roles).some((g) => g.scope === 'org' || g.permission === 'people.manage')) {
    throw denied('privileged_person', 'У сотрудника права шире службы: его вход ведёт ответственный за сотрудников');
  }
}

/** Выдать или снять роли: оформляет people.appoint, особые роли — people.privileged. */
export function ensureMayAppoint(me: Principal, before: string[], after: string[]): void {
  if (!scopeOf(me, 'people.appoint')) throw forbidden();
  const changed = [...after.filter((r) => !before.includes(r)), ...before.filter((r) => !after.includes(r))];
  if (changed.some(isPrivileged) && !scopeOf(me, 'people.privileged')) {
    throw denied('privileged_role', 'Администратора, директора и ответственных за сотрудников назначает только администратор');
  }
}

/** Что из назначения действительно меняется: форма присылает и прежние значения. */
export function changesOf(p: Person, a: Appointment): Appointment | null {
  const out: Appointment = {};
  if (a.roles && sorted(a.roles) !== sorted(p.roles)) out.roles = a.roles;
  if (a.memberships && byService(a.memberships) !== byService(p.memberships)) out.memberships = a.memberships;
  if (a.active !== undefined && a.active !== p.active) out.active = a.active;
  return Object.keys(out).length ? out : null;
}

export function checkAppointment(me: Principal, p: Person, change: Appointment, reason: string | undefined): void {
  if (p.id === me.userId) throw denied('own_rights', 'Свои роли, службы и активность менять нельзя');
  ensureMayAppoint(me, p.roles, change.roles ?? p.roles);
  if (!reason?.trim()) throw new HttpError(400, 'reason_required', 'Укажите основание изменения');
}
