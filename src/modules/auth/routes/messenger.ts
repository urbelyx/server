import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import * as messenger from '../service/messenger.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

/** Вход через MAX и свои привязки (договор 0.23.0). Отвязка у сотрудника — в модуле people. */
export function messengerRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get('/auth/messenger/channels', opts('listMessengerChannels'), async () => messenger.channels());
  app.post<{ Body: { channel: 'max'; deviceId?: string; deviceName?: string } }>('/auth/messenger/start', opts('startMessengerLogin'), async (req) => {
    if (!ctx.pool) throw new Error('База не подключена');
    return messenger.startLogin(ctx.pool, req.body);
  });
  app.post<{ Body: { requestToken: string } }>('/auth/messenger/poll', opts('pollMessengerLogin'), async (req, reply) => {
    if (!ctx.pool) throw new Error('База не подключена');
    const out = await messenger.pollLogin(ctx.pool, req.body.requestToken, req.ip ?? null);
    return 'state' in out ? reply.code(202).send(out) : out;
  });
  app.get('/me/messenger', opts('listMyMessengers'), async (req) => inOrg(ctx, req, (db, me) => messenger.myLinks(db, me.userId)));
  app.post('/me/messenger', opts('linkMyMessenger'), async (req) => inOrg(ctx, req, (db, me) => messenger.issueLink(db, me)));
  app.delete<{ Params: { channel: 'max' } }>('/me/messenger/:channel', opts('unlinkMyMessenger'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => messenger.unlink(db, me, me.userId, req.params.channel));
    return reply.code(204).send();
  });
}
