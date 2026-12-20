import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { Person } from '../repo/people.ts';
import * as extras from '../service/extras.ts';

type Id = { personId: string };
const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export function extraRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get('/people/specialties', opts('listSpecialties'), async () => extras.specialties());
  app.put<{ Params: Id; Body: { availability: Person['availability'] } }>('/people/:personId/availability', opts('setAvailability'), async (req) =>
    inOrg(ctx, req, (db, me) => extras.setAvailability(db, me, req.params.personId, req.body.availability)),
  );
  app.put<{ Params: Id; Body: { specialties: string[] } }>('/people/:personId/specialties', opts('setSpecialties'), async (req) =>
    inOrg(ctx, req, (db, me) => extras.setSpecialties(db, me, req.params.personId, req.body.specialties)),
  );
  app.post<{ Params: Id }>('/people/:personId/push-test', opts('testPersonPush'), async (req, reply) =>
    reply.code(202).send(await inOrg(ctx, req, (db, me) => extras.pushTest(db, me, req.params.personId))),
  );
  app.get<{ Params: Id }>('/people/:personId/messenger', opts('listPersonMessengers'), async (req) =>
    inOrg(ctx, req, (db, me) => extras.personMessengers(db, me, req.params.personId)),
  );
  app.delete<{ Params: Id & { channel: 'max' } }>('/people/:personId/messenger/:channel', opts('unlinkPersonMessenger'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => extras.unlinkPersonMessenger(db, me, req.params.personId, req.params.channel));
    return reply.code(204).send();
  });
}
