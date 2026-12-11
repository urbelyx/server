import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { changePassword, logout } from '../service/account.ts';
import { login, type LoginInput } from '../service/login.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function authRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.post<{ Body: LoginInput }>('/auth/login', opts('login'), async (req) => {
    if (!ctx.pool) throw new Error('База не подключена');
    return login(ctx.pool, req.body);
  });
  app.post('/auth/logout', opts('logout'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => logout(db, me));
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
