import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import type { ResolutionKind } from '../repo/tasks.ts';
import * as actions from '../service/actions.ts';
import { refer, type ReferralInput } from '../service/referral.ts';
import { history } from '../service/history.ts';
import { reassign, type ReassignInput } from '../service/reassign.ts';
import { sendToRepair } from '../service/outage-link.ts';
import { addProgress, listNotes } from '../service/notes.ts';
import type { ActionWords } from '../service/refused-words.ts';
import * as tasks from '../service/tasks.ts';
import { transfer, type TransferInput } from '../service/transfer.ts';
import { resumeWait, setWait, type WaitInput } from '../service/waits.ts';
import { workload } from '../service/workload.ts';
import { acting, opts } from './common.ts';

type Tid = { taskId: string };
type V = { expectedVersion?: number };

/** Действие, которое закрывает заявку, и слова к нему. */
const closing = (taskId: string, said: string | undefined): { words: ActionWords } => ({ words: { about: { taskId }, said, closing: true } });

/** Ход задачи: счётчики, история, закрыть без выезда, передать, вернуть, взять себе. */
export function flowRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get<{ Querystring: { serviceId?: string } }>('/tasks/counts', opts('countTasks'), async (req) =>
    inOrg(ctx, req, (db, me) => tasks.counts(db, me, req.query.serviceId)),
  );
  app.get<{ Querystring: { serviceId: string } }>('/tasks/workload', opts('getTaskWorkload'), async (req) =>
    inOrg(ctx, req, (db, me) => workload(db, me, req.query.serviceId)),
  );
  app.get<{ Params: Tid }>('/tasks/:taskId/history', opts('getTaskHistory'), async (req) =>
    inOrg(ctx, req, (db, me) => history(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid; Body: { kind: Extract<ResolutionKind, 'consultation' | 'solved_by_phone'>; note: string } & V }>('/tasks/:taskId/resolve', opts('resolveTask'), async (req) =>
    acting(ctx, req, `resolve:${req.params.taskId}`, (db, me) =>
      actions.resolve(db, me, req.params.taskId, req.body.kind, req.body.note, req.body.expectedVersion), closing(req.params.taskId, req.body.note)),
  );
  app.post<{ Params: Tid; Body: ReferralInput }>('/tasks/:taskId/referral', opts('referTask'), async (req) =>
    acting(ctx, req, `referral:${req.params.taskId}`, (db, me) => refer(db, me, req.params.taskId, req.body), closing(req.params.taskId, req.body.note)),
  );
  app.post<{ Params: Tid; Body: TransferInput }>('/tasks/:taskId/transfer', opts('transferTask'), async (req) =>
    acting(ctx, req, `transfer:${req.params.taskId}`, (db, me) => transfer(db, me, req.params.taskId, req.body),
      { words: { about: { taskId: req.params.taskId }, said: req.body.reason } }),
  );
  app.post<{ Params: Tid; Body: { reason: string } & V }>('/tasks/:taskId/return', opts('returnTask'), async (req) =>
    acting(ctx, req, `return:${req.params.taskId}`, (db, me) =>
      actions.returnTask(db, me, req.params.taskId, req.body.reason, req.body.expectedVersion), { words: { about: { taskId: req.params.taskId }, said: req.body.reason } }),
  );
  app.post<{ Params: Tid; Body?: V }>('/tasks/:taskId/take', opts('takeTask'), async (req) =>
    acting(ctx, req, `take:${req.params.taskId}`, (db, me) => actions.take(db, me, req.params.taskId, req.body?.expectedVersion)),
  );
  app.post<{ Params: Tid; Body: V }>('/tasks/:taskId/outage-repair', opts('sendOutageTaskToRepair'), async (req) =>
    acting(ctx, req, `outage-repair:${req.params.taskId}`, (db, me) => sendToRepair(db, me, req.params.taskId, req.body.expectedVersion)),
  );
  app.get<{ Params: Tid }>('/tasks/:taskId/notes', opts('listTaskNotes'), async (req) =>
    inOrg(ctx, req, (db, me) => listNotes(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid; Body: { text: string } }>('/tasks/:taskId/notes', opts('addTaskNote'), async (req, reply) =>
    reply.code(201).send(await acting(ctx, req, `note:${req.params.taskId}`, (db, me) => addProgress(db, me, req.params.taskId, req.body.text),
      { words: { about: { taskId: req.params.taskId }, said: req.body.text } })),
  );
  app.post<{ Params: Tid; Body: WaitInput }>('/tasks/:taskId/wait', opts('setTaskWait'), async (req) =>
    acting(ctx, req, `wait:${req.params.taskId}`, (db, me) => setWait(db, me, req.params.taskId, req.body),
      { words: { about: { taskId: req.params.taskId }, said: req.body.note } }),
  );
  app.delete<{ Params: Tid; Querystring: V }>('/tasks/:taskId/wait', opts('endTaskWait'), async (req) =>
    acting(ctx, req, `wait-end:${req.params.taskId}`, (db, me) =>
      resumeWait(db, me, req.params.taskId, req.query.expectedVersion === undefined ? undefined : Number(req.query.expectedVersion))),
  );
  app.post<{ Params: { personId: string }; Body: ReassignInput }>('/people/:personId/tasks/reassign', opts('reassignTasks'), async (req) =>
    acting(ctx, req, `reassign:${req.params.personId}`, (db, me) => reassign(db, me, req.params.personId, req.body)),
  );
}
