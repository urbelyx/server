import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { saveHeartbeat, readState, readStatus, type HeartbeatRow } from '../repo/state.ts';
import { received, type BatchMeta } from '../service/batch.ts';
import { pushContacts, pushPayments, pushReadings, pushReceiptSnapshot, type ReceiptBatch } from '../service/billing.ts';
import { pushCalls } from '../service/calls.ts';
import { pushDebtSnapshot, type DebtBatch } from '../service/debts.ts';
import { pushRefs } from '../service/refs.ts';
import { relaxedBatch } from '../service/validate.ts';

type Batch = BatchMeta & { items: unknown[] };
const batchOpts = (operationId: string, batchName: string) => ({
  config: { operationId },
  schema: { body: relaxedBatch(batchName) },
});

/** Приём от агента подключений. Пачка — одна транзакция, звонки — частями (service/calls.ts); плохие записи — в rejected. */
export async function pushRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  const refs = [
    ['/integration/units', 'pushUnits', 'UnitBatch', 'units'],
    ['/integration/houses', 'pushHouses', 'HouseBatch', 'houses'],
    ['/integration/accounts', 'pushAccounts', 'AccountBatch', 'accounts'],
    ['/integration/meters', 'pushMeters', 'MeterBatch', 'meters'],
  ] as const;
  for (const [path, op, schema, table] of refs) {
    app.post<{ Body: Batch }>(path, batchOpts(op, schema), async (req) =>
      inOrg(ctx, req, (db, me) => pushRefs(db, me.orgId, table, received(req.body))),
    );
  }
  app.post<{ Body: DebtBatch }>('/integration/debt-snapshots', batchOpts('pushDebtSnapshot', 'DebtSnapshotBatch'), async (req) =>
    inOrg(ctx, req, (db, me) => pushDebtSnapshot(db, me.orgId, received(req.body))),
  );
  const billing = [
    ['/integration/payments', 'pushPayments', 'PaymentBatch', pushPayments],
    ['/integration/readings', 'pushReadings', 'ReadingBatch', pushReadings],
    ['/integration/contacts', 'pushContacts', 'ContactBatch', pushContacts],
  ] as const;
  for (const [path, op, schema, push] of billing) {
    app.post<{ Body: Batch }>(path, batchOpts(op, schema), async (req) => inOrg(ctx, req, (db, me) => push(db, me.orgId, received(req.body))));
  }
  app.post<{ Body: ReceiptBatch }>('/integration/receipt-snapshots', batchOpts('pushReceiptSnapshot', 'ReceiptSnapshotBatch'), async (req) =>
    inOrg(ctx, req, (db, me) => pushReceiptSnapshot(db, me.orgId, received(req.body))),
  );
  app.post<{ Body: Batch }>('/integration/calls', batchOpts('pushCalls', 'CallBatch'), async (req) => {
    if (!ctx.pool) throw new Error('База не подключена');
    return pushCalls(ctx.pool, req.principal!, received(req.body));
  });
  type Hb = Omit<HeartbeatRow, 'orgId' | 'queryVersion' | 'lastError'> & Partial<Pick<HeartbeatRow, 'queryVersion' | 'lastError'>>;
  const hbOpts = { config: { operationId: 'pushHeartbeat' }, schema: schemaFor('pushHeartbeat') };
  app.post<{ Body: Hb }>('/integration/heartbeat', hbOpts, async (req, reply) => {
    const b = req.body;
    await inOrg(ctx, req, (db, me) =>
      saveHeartbeat(db, { ...b, orgId: me.orgId, queryVersion: b.queryVersion ?? null, lastError: b.lastError ?? null }),
    );
    return reply.code(204).send();
  });
  const stateOpts = { config: { operationId: 'getIntegrationState' }, schema: schemaFor('getIntegrationState') };
  app.get<{ Querystring: { connector: string } }>('/integration/state', stateOpts, async (req) =>
    inOrg(ctx, req, (db) => readState(db, req.query.connector)),
  );
  const statusOpts = { config: { operationId: 'getIntegrationStatus' }, schema: schemaFor('getIntegrationStatus') };
  app.get('/integration/status', statusOpts, async (req) => inOrg(ctx, req, (db) => readStatus(db)));
}
