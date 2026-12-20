import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { register, unregister } from '../service/devices.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function pushRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.put<{ Body: { provider: 'fcm'; token: string } }>('/me/device', opts('registerDevice'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => register(db, me, req.body));
    return reply.code(204).send();
  });
  app.delete('/me/device', opts('unregisterDevice'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => unregister(db, me));
    return reply.code(204).send();
  });
}
