import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from '../../http/context.ts';
import { meteringRoutes } from './routes/metering.ts';
import { meteringPushRoutes } from './routes/push.ts';

export async function meteringModuleRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  await meteringPushRoutes(app, ctx);
  await meteringRoutes(app, ctx);
}
