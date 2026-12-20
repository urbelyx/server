import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { relaxedBatch, type BatchMeta } from '../../integration/index.ts';
import { pushMeterDays, pushMeters } from '../service/push.ts';

type Batch = BatchMeta & { items: unknown[]; checked?: { meterExternalId: string; from: string; to: string }[] };
const batchOpts = (operationId: string, batchName: string) => ({ config: { operationId }, schema: { body: relaxedBatch(batchName) } });

/** Приём от подключения учёта по приборам (право integration.push, роль agent). */
export async function meteringPushRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.post<{ Body: Batch }>('/integration/meters', batchOpts('pushMeters', 'MeterBatch'), async (req) =>
    inOrg(ctx, req, (db, me) => pushMeters(db, me.orgId, req.body)),
  );
  app.post<{ Body: Batch }>('/integration/meter-days', batchOpts('pushMeterDays', 'MeterDayBatch'), async (req) =>
    inOrg(ctx, req, (db, me) => pushMeterDays(db, me.orgId, me.userId, req.body)),
  );
}
