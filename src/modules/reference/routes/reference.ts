import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { listTopics, type TopicUpdate } from '../repo/topics.ts';
import { saveTopic } from '../service/reference.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

/** Справка бота: просмотр и правка тем (право settings.manage). */
export async function referenceRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get('/reference/topics', opts('listReferenceTopics'), async (req) => inOrg(ctx, req, async (db) => ({ items: await listTopics(db) })));
  app.put<{ Params: { code: string }; Body: TopicUpdate }>('/reference/topics/:code', opts('putReferenceTopic'), async (req) =>
    inOrg(ctx, req, (db, me) => saveTopic(db, me.orgId, me.userId, req.params.code, req.body)),
  );
}
