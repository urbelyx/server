import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { listExports } from '../repo/exports.ts';
import { listSubmissions, type SubmissionStatus } from '../repo/submissions.ts';
import { buildExport, downloadExport, dropStale, markExport } from '../service/exports.ts';
import { decideReading } from '../service/submit.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Page = { limit?: number; offset?: number };

/** Показания жителей и файл показаний (право readings.manage). */
export async function readingsRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: Page & { status?: SubmissionStatus } }>('/meter-submissions', opts('listMeterSubmissions'), async (req) =>
    inOrg(ctx, req, (db) => listSubmissions(db, { status: req.query.status, limit: req.query.limit ?? 50, offset: req.query.offset ?? 0 })),
  );
  for (const [action, op] of [['accept', 'acceptMeterSubmission'], ['reject', 'rejectMeterSubmission']] as const) {
    app.post<{ Params: { submissionId: string } }>(`/meter-submissions/:submissionId/${action}`, opts(op), async (req) =>
      inOrg(ctx, req, (db, me) => decideReading(db, me, req.params.submissionId, action)),
    );
  }
  app.get<{ Querystring: Page }>('/readings-exports', opts('listReadingsExports'), async (req) =>
    inOrg(ctx, req, (db) => listExports(db, { limit: req.query.limit ?? 50, offset: req.query.offset ?? 0 })),
  );
  app.post('/readings-exports', opts('buildReadingsExport'), async (req, reply) => {
    await inOrg(ctx, req, (db) => dropStale(db));
    const e = await inOrg(ctx, req, (db, me) => buildExport(db, me));
    return reply.code(201).send(e);
  });
  app.get<{ Params: { exportId: string } }>('/readings-exports/:exportId/file', opts('downloadReadingsExport'), async (req, reply) => {
    const f = await inOrg(ctx, req, (db, me) => downloadExport(db, me, req.params.exportId));
    return reply.type('application/xml').header('content-disposition', `attachment; filename="${f.fileName}"`).send(f.body);
  });
  for (const [action, op, to] of [['checked', 'checkReadingsExport', 'checked'], ['discard', 'discardReadingsExport', 'discarded']] as const) {
    app.post<{ Params: { exportId: string }; Body: { note?: string } | undefined }>(`/readings-exports/:exportId/${action}`, opts(op), async (req) =>
      inOrg(ctx, req, (db, me) => markExport(db, me, req.params.exportId, to, req.body?.note?.trim() || null)),
    );
  }
}
