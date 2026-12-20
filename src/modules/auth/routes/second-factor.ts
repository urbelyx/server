import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { confirmSetup, disableOwn, startSetup, stateOf } from '../service/second-factor.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Code = { Body: { code: string } };

/** Свой второй шаг входа: состояние, подключение (секрет → код), отключение, если не обязателен. */
export function secondFactorRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get('/auth/second-factor', opts('getSecondFactor'), async (req) => inOrg(ctx, req, (db, me) => stateOf(db, me.userId, me.roles)));
  app.post('/auth/second-factor/setup', opts('startSecondFactorSetup'), async (req) => inOrg(ctx, req, (db, me) => startSetup(db, me)));
  app.post<Code>('/auth/second-factor/confirm', opts('confirmSecondFactorSetup'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => confirmSetup(db, me, req.body.code));
    return reply.code(204).send();
  });
  app.delete<Code>('/auth/second-factor', opts('disableSecondFactor'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => disableOwn(db, me, req.body.code));
    return reply.code(204).send();
  });
}
