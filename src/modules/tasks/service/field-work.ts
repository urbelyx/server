// Выдача задачи по электроэнергии и отметка «внесено в учётную систему» — для модуля долгов.
import type { PoolClient } from 'pg';
import { conflict, notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { getService } from '../../services/index.ts';
import { ensureWorkType } from '../../worktypes/index.ts';
import { insertFieldWork, markEntered, openTaskFor } from '../repo/field-work.ts';
import * as repo from '../repo/tasks.ts';
import { DUE_DAYS, TOPICS, type PowerKind } from './field-rules.ts';
import { insertPlanned } from './insert.ts';

export interface PowerTaskInput {
  kind: PowerKind;
  accountId: string;
  houseId: string | null;
  address: string;
  serviceId: string | null;
  debt: number;
  months: number;
  powerOffSince: string | null;
  noticeDeliveredOn: string | null;
  noticeMethod: string | null;
  description: string;
}

export async function createPowerTask(db: PoolClient, me: Principal, p: PowerTaskInput): Promise<repo.Task> {
  await db.query(`select pg_advisory_xact_lock(hashtext($1))`, [`power:${p.accountId}:${p.kind}`]);
  const open = await openTaskFor(db, p.accountId, p.kind);
  if (open) throw conflict(`По этому помещению уже есть задача №${open}`, 'already_issued');
  const service = p.serviceId ? await getService(db, p.serviceId) : null;
  if (!service) throw conflict('Дом не закреплён за участком — сначала закрепите его в «Дома и участки»', 'no_area');
  const topic = TOPICS[p.kind];
  const wt = await ensureWorkType(db, me.orgId, { code: topic.code, title: topic.title, dueMinutes: DUE_DAYS[p.kind] * 24 * 60 });
  const now = new Date();
  const id = await insertPlanned(db, me.orgId, me.userId, {
    workTypeId: wt, service, title: topic.title, description: p.description, address: { text: p.address, houseId: p.houseId },
    applicantPhone: null, source: { kind: 'manual', externalId: null }, receivedAt: now.toISOString(), externalDueAt: null,
    dueAt: new Date(now.getTime() + DUE_DAYS[p.kind] * 86_400_000).toISOString(), ownWork: true,
  });
  await insertFieldWork(db, { taskId: id, orgId: me.orgId, ...p });
  return (await repo.getTask(db, id))!;
}

export async function markPowerEntered(db: PoolClient, me: Principal, taskId: string): Promise<void> {
  if (!(await markEntered(db, taskId, me.userId))) {
    const exists = await db.query(`select 1 from core.task_field_work where task_id = $1`, [taskId]);
    if (!exists.rowCount) throw notFound();
    throw conflict('Результата ещё нет или уже отмечено', 'bad_status');
  }
}
