import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import * as devices from '../service/devices.ts';
import { extraRoutes } from './extras.ts';
import * as people from '../service/people.ts';

type Id = { personId: string };

export async function peopleRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

  app.get<{ Querystring: { serviceId?: string; active?: boolean } }>('/people', opts('listPeople'), async (req) => ({
    items: await inOrg(ctx, req, (db, me) => people.list(db, me, req.query)),
  }));

  app.post<{ Body: people.PersonInput }>('/people', opts('createPerson'), async (req, reply) => {
    const person = await inOrg(ctx, req, (db, me) => people.create(db, me, req.body));
    return reply.code(201).send(person);
  });

  app.get<{ Params: Id }>('/people/:personId', opts('getPerson'), async (req) =>
    inOrg(ctx, req, (db, me) => people.get(db, me, req.params.personId)),
  );

  app.put<{ Params: Id; Body: { login: string; temporaryPassword: string } }>(
    '/people/:personId/credentials',
    opts('setCredentials'),
    async (req, reply) => {
      const { login, temporaryPassword } = req.body;
      await inOrg(ctx, req, (db, me) => people.credentials(db, me, req.params.personId, login, temporaryPassword));
      return reply.code(204).send();
    },
  );

  sessionRoutes(app, ctx, opts);
  deviceRoutes(app, ctx, opts);
  extraRoutes(app, ctx);

  app.patch<{ Params: Id; Body: people.PersonInput }>('/people/:personId', opts('updatePerson'), async (req) =>
    inOrg(ctx, req, (db, me) => people.update(db, me, req.params.personId, req.body)),
  );
}

type Opts = (operationId: string) => object;

/** Входы сотрудника: список, завершить один или все, попытки входа. */
function sessionRoutes(app: FastifyInstance, ctx: ModuleContext, opts: Opts): void {
  app.get<{ Params: Id }>('/people/:personId/sessions', opts('listPersonSessions'), async (req) =>
    inOrg(ctx, req, (db, me) => people.sessions(db, me, req.params.personId)),
  );
  app.delete<{ Params: Id }>('/people/:personId/sessions', opts('endPersonSessions'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => people.endAll(db, me, req.params.personId));
    return reply.code(204).send();
  });
  app.delete<{ Params: Id & { sessionId: string } }>('/people/:personId/sessions/:sessionId', opts('endPersonSession'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => people.endOne(db, me, req.params.personId, req.params.sessionId));
    return reply.code(204).send();
  });
  app.delete<{ Params: Id }>('/people/:personId/lock', opts('unlockPerson'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => people.unlock(db, me, req.params.personId));
    return reply.code(204).send();
  });
  app.post<{ Params: Id }>('/people/:personId/login-code', opts('issueLoginCode'), async (req) =>
    inOrg(ctx, req, (db, me) => people.loginCode(db, me, req.params.personId)),
  );
  app.delete<{ Params: Id }>('/people/:personId/second-factor', opts('resetPersonSecondFactor'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => people.resetTwoStep(db, me, req.params.personId));
    return reply.code(204).send();
  });
  app.get<{ Params: Id; Querystring: { limit?: number } }>('/people/:personId/logins', opts('listPersonLogins'), async (req) =>
    inOrg(ctx, req, (db, me) => people.logins(db, me, req.params.personId, req.query.limit ?? 50)),
  );
}

type DeviceParams = { Params: Id & { deviceId: string } };

/** Телефоны сотрудников: ждущие подтверждения, подтвердить, отвязать. */
function deviceRoutes(app: FastifyInstance, ctx: ModuleContext, opts: Opts): void {
  app.get<{ Querystring: { state?: 'pending' | 'approved' | 'all' } }>('/people/devices', opts('listDevices'), async (req) =>
    inOrg(ctx, req, (db, me) => devices.devices(db, me, req.query.state)),
  );
  app.get<{ Params: Id }>('/people/:personId/devices', opts('listPersonDevices'), async (req) =>
    inOrg(ctx, req, (db, me) => devices.personDevices(db, me, req.params.personId)),
  );
  app.post<DeviceParams>('/people/:personId/devices/:deviceId/approve', opts('approvePersonDevice'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => devices.approve(db, me, req.params.personId, req.params.deviceId));
    return reply.code(204).send();
  });
  app.delete<DeviceParams>('/people/:personId/devices/:deviceId', opts('removePersonDevice'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => devices.remove(db, me, req.params.personId, req.params.deviceId));
    return reply.code(204).send();
  });
}
