import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { listAgreements } from '../repo/agreements.ts';
import { listPartners, type PartnerKind } from '../repo/partners.ts';
import * as agreements from '../service/agreements.ts';
import * as partners from '../service/partners.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function partnersRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: { kind?: PartnerKind; archived?: boolean } }>('/partners', opts('listPartners'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await listPartners(db, req.query) })),
  );
  app.post<{ Body: partners.PartnerInput }>('/partners', opts('createPartner'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => partners.create(db, me, req.body))),
  );
  app.patch<{ Params: { partnerId: string }; Body: partners.PartnerInput }>('/partners/:partnerId', opts('updatePartner'), async (req) =>
    inOrg(ctx, req, (db, me) => partners.update(db, me, req.params.partnerId, req.body)),
  );
  app.get<{ Querystring: { partnerId?: string; current?: boolean } }>('/agreements', opts('listAgreements'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await listAgreements(db, req.query) })),
  );
  app.post<{ Body: agreements.AgreementInput }>('/agreements', opts('createAgreement'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => agreements.create(db, me, req.body))),
  );
  app.post<{ Params: { agreementId: string }; Body: { validTo: string } }>('/agreements/:agreementId/end', opts('endAgreement'), async (req) =>
    inOrg(ctx, req, (db, me) => agreements.end(db, me, req.params.agreementId, req.body.validTo)),
  );
}
