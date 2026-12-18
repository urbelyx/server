import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import * as repo from '../repo/mappings.ts';
import type { TopicHint } from '../repo/hints.ts';
import { checkHints, replaceHints } from '../service/hints.ts';
import { replaceRoutes, replaceTopics } from '../service/mappings.ts';
import { listTopicHints } from '../repo/hints.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function mappingRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get('/integration/topic-codes', opts('listTopicCodes'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await repo.listTopicCodes(db) })),
  );
  type Put = { Body: { items: repo.TopicCode[] }; Querystring: { applyToOpen?: boolean; quietBefore?: string } };
  app.put<Put>('/integration/topic-codes', opts('replaceTopicCodes'), async (req) =>
    inOrg(ctx, req, (db, me) =>
      replaceTopics(db, me, req.body.items, { apply: req.query.applyToOpen ?? false, quietBefore: req.query.quietBefore })),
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
  app.get('/integration/topic-hints', opts('listTopicHints'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await listTopicHints(db) })),
  );
  app.put<{ Body: { items: TopicHint[] } }>('/integration/topic-hints', opts('replaceTopicHints'), async (req) =>
    inOrg(ctx, req, (db, me) => replaceHints(db, me, req.body.items)),
  );
  type Check = { Body: { items: { text: string; workTypeId?: string | null }[] } };
  app.post<Check>('/integration/topic-hints/check', opts('checkTopicHints'), async (req) =>
    inOrg(ctx, req, (db) => checkHints(db, req.body.items)),
  );
}
