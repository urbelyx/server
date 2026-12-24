import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { acting, taskOpts as opts } from '../../tasks/index.ts';
import * as actions from '../service/actions.ts';
import { taskDangers } from '../service/dangers.ts';
import type { EmergencyEnd } from '../service/finish.ts';
import { digest } from '../service/digest.ts';
import { mergeDangers, splitDanger, type DangerMerge, type DangerSplit } from '../service/join.ts';
import { list, type ListInput } from '../service/view.ts';

type Sid = { signalId: string };
type Tid = { taskId: string };
type Did = { dangerId: string };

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
  app.get<{ Params: Tid }>('/tasks/:taskId/dangers', opts('listTaskDangers'), async (req) => inOrg(ctx, req, (db, me) => taskDangers(db, me, req.params.taskId)));
  app.post<{ Params: Did; Body: DangerMerge }>('/dangers/:dangerId/merge', opts('mergeDanger'), async (req) =>
    acting(ctx, req, `danger-merge:${req.params.dangerId}`, (db, me) => mergeDangers(db, me, req.params.dangerId, req.body)));
  app.post<{ Params: Did; Body: DangerSplit }>('/dangers/:dangerId/split', opts('splitDanger'), async (req) =>
    acting(ctx, req, `danger-split:${req.params.dangerId}`, (db, me) => splitDanger(db, me, req.params.dangerId, req.body)));
  app.post<{ Params: Tid; Body?: { takeOver?: boolean } }>('/tasks/:taskId/triage', opts('triageTask'), async (req) =>
    acting(ctx, req, `triage:${req.params.taskId}`, (db, me) => actions.takeTriage(db, me, req.params.taskId, req.body?.takeOver ?? false)));
  app.post<{ Params: Tid }>('/tasks/:taskId/triage/release', opts('releaseTriage'), async (req) =>
    acting(ctx, req, `triage-release:${req.params.taskId}`, (db, me) => actions.releaseTriage(db, me, req.params.taskId)));
}
