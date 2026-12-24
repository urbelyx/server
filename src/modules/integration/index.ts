import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from '../../http/context.ts';
import { mappingRoutes } from './routes/mappings.ts';
import { pushRoutes } from './routes/push.ts';

export { workTypeForTopic } from './repo/mappings.ts';
export { saveBotSeen } from './repo/state.ts';
export { checkItem } from './service/validate.ts';
export { phoneKey } from './service/phone-key.ts';

export async function integrationRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  await pushRoutes(app, ctx);
  await mappingRoutes(app, ctx);
}
export { retokenizeHouses } from './service/retokenize.ts';
