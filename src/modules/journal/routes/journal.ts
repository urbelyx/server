import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { badRequest } from '../../../http/errors.ts';
import { schemaFor } from '../../../http/schema.ts';
import { serviceFilter } from '../../rights/index.ts';
import { journalPage, type JournalQuery } from '../repo/page.ts';
import { hideReasons } from '../service/reasons.ts';

type Query = Omit<JournalQuery, 'serviceIds' | 'limit'> & { limit?: number };

export async function journalRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: Query }>('/journal', { config: { operationId: 'listJournal' }, schema: schemaFor('listJournal') }, async (req) =>
    inOrg(ctx, req, async (db, me) => {
      const q = req.query;
      if (q.from && q.to && Date.parse(q.to) <= Date.parse(q.from)) throw badRequest('Конец периода раньше начала');
      const serviceIds = serviceFilter(me, 'journal.view');
      const page = await journalPage(db, { ...q, limit: q.limit ?? 50, serviceIds });
      return { ...page, items: await hideReasons(db, me, page.items) };
    }),
  );
}
