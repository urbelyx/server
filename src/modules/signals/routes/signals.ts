import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { acting, taskOpts as opts } from '../../tasks/index.ts';
import * as actions from '../service/actions.ts';
import type { EmergencyEnd } from '../service/finish.ts';
import { digest } from '../service/digest.ts';
import { list, type ListInput } from '../service/view.ts';

type Sid = { signalId: string };
type Tid = { taskId: string };

export async function signalsRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: ListInput }>('/signals', opts('listSignals'), async (req) => inOrg(ctx, req, (db, me) => list(db, me, req.query)));
  app.get('/signals/digest', opts('getSignalDigest'), async (req) => inOrg(ctx, req, (db, me) => digest(db, me)));
  const act = { accept: actions.accept, release: actions.release, confirm: actions.confirmEmergency };
  const operation = { accept: 'acceptSignal', release: 'releaseSignal', confirm: 'confirmEmergency' };
  for (const name of Object.keys(act) as (keyof typeof act)[]) {
    app.post<{ Params: Sid }>(`/signals/:signalId/${name}`, opts(operation[name]), async (req) =>
      acting(ctx, req, `signal-${name}:${req.params.signalId}`, (db, me) => act[name](db, me, req.params.signalId)));
  }
  const end = { resolve: actions.resolveEmergency, dismiss: actions.dismissEmergency };
  const endOperation = { resolve: 'resolveEmergency', dismiss: 'dismissEmergency' };
  for (const name of Object.keys(end) as (keyof typeof end)[]) {
    app.post<{ Params: Sid; Body: EmergencyEnd }>(`/signals/:signalId/${name}`, opts(endOperation[name]), async (req) =>
      acting(ctx, req, `signal-${name}:${req.params.signalId}`, (db, me) => end[name](db, me, req.params.signalId, req.body)));
  }
  app.post<{ Params: Tid; Body?: { takeOver?: boolean } }>('/tasks/:taskId/triage', opts('triageTask'), async (req) =>
    acting(ctx, req, `triage:${req.params.taskId}`, (db, me) => actions.takeTriage(db, me, req.params.taskId, req.body?.takeOver ?? false)));
  app.post<{ Params: Tid }>('/tasks/:taskId/triage/release', opts('releaseTriage'), async (req) =>
    acting(ctx, req, `triage-release:${req.params.taskId}`, (db, me) => actions.releaseTriage(db, me, req.params.taskId)));
}
