import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { LinkStatus } from '../repo/account-links.ts';
import { listLinks } from '../repo/account-staff.ts';
import { decideLink } from '../service/account-staff.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

/** Привязки жителей к лицевым счетам для сотрудника (право accounts.confirm). */
export async function accountLinkRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: { status?: LinkStatus; limit?: number; offset?: number } }>('/account-links', opts('listAccountLinks'), async (req) =>
    inOrg(ctx, req, (db) => listLinks(db, { status: req.query.status, limit: req.query.limit ?? 50, offset: req.query.offset ?? 0 })),
  );
  const actions = [['confirm', 'confirmAccountLink'], ['reject', 'rejectAccountLink'], ['revoke', 'revokeAccountLink']] as const;
  for (const [action, op] of actions) {
    app.post<{ Params: { linkId: string } }>(`/account-links/:linkId/${action}`, opts(op), async (req) =>
      inOrg(ctx, req, (db, me) => decideLink(db, me, req.params.linkId, action)),
    );
  }
}
