import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from '../../http/context.ts';
import { mappingRoutes } from './routes/mappings.ts';
import { pushRoutes } from './routes/push.ts';

export { workTypeForTopic } from './repo/mappings.ts';
export { saveStream } from './repo/state.ts';
export { eachItem, fullMark, type BatchMeta, type BatchResult, type Outcome } from './service/batch.ts';
export { relaxedBatch } from './service/validate.ts';

export async function integrationRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  await pushRoutes(app, ctx);
  await mappingRoutes(app, ctx);
}
