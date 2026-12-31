// Решения сотрудника по привязкам: подтвердить или отказать (ждущую), снять (действующую). Гонка — 409.
import type { Queryable } from '../../../db/pool.ts';
import { conflict, notFound } from '../../../http/errors.ts';
import { record, type JournalAction } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { decide, type LinkStatus } from '../repo/account-links.ts';
import { linkById } from '../repo/account-staff.ts';

type Action = 'confirm' | 'reject' | 'revoke';
const RULE: Record<Action, { from: LinkStatus[]; to: Parameters<typeof decide>[3]; journal: JournalAction; message: string }> = {
  confirm: { from: ['pending'], to: { status: 'confirmed', method: 'staff' }, journal: 'accounts.link_confirmed', message: 'Привязка уже не ждёт решения' },
  reject: { from: ['pending'], to: { status: 'rejected' }, journal: 'accounts.link_rejected', message: 'Привязка уже не ждёт решения' },
  revoke: { from: ['confirmed'], to: { status: 'revoked', reason: 'by_staff' }, journal: 'accounts.link_revoked', message: 'Привязка не действует' },
};

export async function decideLink(db: Queryable, me: Principal, id: string, action: Action) {
  if (!(await linkById(db, id))) throw notFound();
  const rule = RULE[action];
  if (!(await decide(db, id, rule.from, { ...rule.to, by: me.userId }))) throw conflict(rule.message, 'link_state');
  await record(db, { orgId: me.orgId, actorId: me.userId, action: rule.journal, objectType: 'account_link', objectId: id, details: {} });
  return (await linkById(db, id))!;
}
