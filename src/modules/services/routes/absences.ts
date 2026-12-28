import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { Absence } from '../repo/absences.ts';
import * as absences from '../service/absences.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Input = Omit<Absence, 'id' | 'personName' | 'createdBy' | 'createdAt'>;

export function absenceRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get<{ Querystring: absences.AbsenceQuery }>('/absences', opts('listAbsences'), async (req) =>
    inOrg(ctx, req, (db, me) => absences.list(db, me, req.query)),
  );
  app.post<{ Body: Input }>('/absences', opts('createAbsence'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => absences.create(db, me, req.body))),
  );
  app.patch<{ Params: { absenceId: string }; Body: { endsAt: string; expectedEndsAt: string } }>('/absences/:absenceId', opts('updateAbsence'), async (req) =>
    inOrg(ctx, req, (db, me) => absences.changeEnd(db, me, req.params.absenceId, req.body)),
  );
  app.delete<{ Params: { absenceId: string } }>('/absences/:absenceId', opts('deleteAbsence'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => absences.remove(db, me, req.params.absenceId));
    return reply.code(204).send();
  });
}
