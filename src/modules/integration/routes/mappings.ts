import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import * as repo from '../repo/mappings.ts';
import { replaceRoutes, replaceTopics } from '../service/mappings.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function mappingRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get('/integration/topic-codes', opts('listTopicCodes'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await repo.listTopicCodes(db) })),
  );
  type Put = { Body: { items: repo.TopicCode[] }; Querystring: { applyToOpen?: boolean } };
  app.put<Put>('/integration/topic-codes', opts('replaceTopicCodes'), async (req) =>
    inOrg(ctx, req, (db, me) => replaceTopics(db, me, req.body.items, req.query.applyToOpen ?? false)),
  );
  app.get('/integration/topic-codes/unknown', opts('listUnknownTopics'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await repo.listUnknownTopics(db) })),
  );
  app.get('/integration/route-codes', opts('listRouteCodes'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await repo.listRouteCodes(db) })),
  );
  app.put<{ Body: { items: repo.RouteCode[] } }>('/integration/route-codes', opts('replaceRouteCodes'), async (req) =>
    inOrg(ctx, req, (db, me) => replaceRoutes(db, me, req.body.items)),
  );
}
