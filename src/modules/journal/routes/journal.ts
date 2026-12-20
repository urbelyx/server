import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { badRequest } from '../../../http/errors.ts';
import { schemaFor } from '../../../http/schema.ts';
import { scopeOf, serviceIdsOf } from '../../rights/index.ts';
import { journalPage, type JournalQuery } from '../repo/page.ts';

type Query = Omit<JournalQuery, 'serviceIds' | 'limit'> & { limit?: number };

export async function journalRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: Query }>('/journal', { config: { operationId: 'listJournal' }, schema: schemaFor('listJournal') }, async (req) =>
    inOrg(ctx, req, (db, me) => {
      const q = req.query;
      if (q.from && q.to && Date.parse(q.to) <= Date.parse(q.from)) throw badRequest('Конец периода раньше начала');
      const serviceIds = scopeOf(me, 'journal.view') === 'org' ? null : serviceIdsOf(me);
      return journalPage(db, { ...q, limit: q.limit ?? 50, serviceIds });
    }),
  );
}
