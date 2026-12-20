import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { changePassword, logout } from '../service/account.ts';
import { loginByCode } from '../service/login-code.ts';
import { login, type LoginInput } from '../service/login.ts';
import { endSession, sessionsOf } from '../service/sessions.ts';
import { messengerRoutes } from './messenger.ts';
import { secondFactorRoutes } from './second-factor.ts';
import { trustedDeviceRoutes } from './trusted-device.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function authRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.post<{ Body: LoginInput }>('/auth/login', opts('login'), async (req, reply) => {
    if (!ctx.pool) throw new Error('База не подключена');
    const out = await login(ctx.pool, req.body, { ip: req.ip ?? null, userAgent: req.headers['user-agent'] });
    return 'challenge' in out ? reply.code(202).send(out) : out;
  });
  app.post<{ Body: { code: string; deviceId?: string; deviceName?: string } }>('/auth/code', opts('loginByCode'), async (req) => {
    if (!ctx.pool) throw new Error('База не подключена');
    return loginByCode(ctx.pool, req.body, req.ip ?? null);
  });
  app.post('/auth/logout', opts('logout'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => logout(db, me));
    return reply.code(204).send();
  });
  secondFactorRoutes(app, ctx);
  messengerRoutes(app, ctx);
  trustedDeviceRoutes(app, ctx);
  app.get('/me/sessions', opts('listMySessions'), async (req) =>
    inOrg(ctx, req, (db, me) => sessionsOf(db, me.userId, me.sessionId)),
  );
  app.delete<{ Params: { sessionId: string } }>('/me/sessions/:sessionId', opts('endMySession'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => endSession(db, me, me.userId, req.params.sessionId));
    return reply.code(204).send();
  });
  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    '/auth/password',
    opts('changePassword'),
    async (req, reply) => {
      await inOrg(ctx, req, (db, me) => changePassword(db, me, req.body.currentPassword, req.body.newPassword));
      return reply.code(204).send();
    },
  );
}
