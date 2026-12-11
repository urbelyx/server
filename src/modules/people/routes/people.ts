import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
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

  app.patch<{ Params: Id; Body: people.PersonInput }>('/people/:personId', opts('updatePerson'), async (req) =>
    inOrg(ctx, req, (db, me) => people.update(db, me, req.params.personId, req.body)),
  );
}
