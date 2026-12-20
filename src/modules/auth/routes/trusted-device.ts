import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { confirmLogin } from '../service/confirm.ts';
import { myDevice, resetMyDevice } from '../service/devices.ts';
import { decide, loginRequests } from '../service/second-step.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

/** Доверенный телефон (приложение) и подтверждение входа в панель. */
export function trustedDeviceRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.post<{ Body: { challenge: string; code?: string } }>('/auth/login/confirm', opts('confirmLogin'), async (req, reply) => {
    if (!ctx.pool) throw new Error('База не подключена');
    const out = await confirmLogin(ctx.pool, req.body, req.ip ?? null);
    return 'state' in out ? reply.code(202).send(out) : out;
  });
  app.get('/me/trusted-device', opts('getTrustedDevice'), async (req) => inOrg(ctx, req, (db, me) => myDevice(db, me)));
  app.post('/me/trusted-device/reset', opts('resetTrustedDevice'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => resetMyDevice(db, me));
    return reply.code(204).send();
  });
  app.get('/me/login-requests', opts('listLoginRequests'), async (req) => inOrg(ctx, req, (db, me) => loginRequests(db, me)));
  app.post<{ Params: { requestId: string }; Body: { decision: 'approve' | 'deny'; number?: string } }>(
    '/me/login-requests/:requestId',
    opts('decideLoginRequest'),
    async (req, reply) => {
      await inOrg(ctx, req, (db, me) => decide(db, me, req.params.requestId, req.body.decision, req.body.number));
      return reply.code(204).send();
    },
  );
}
