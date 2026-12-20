// Задача из устойчивого сбоя прибора учёта: одна на событие «прибор молчит» (решает модуль metering).
import type { PoolClient } from 'pg';
import { getWorkType } from '../../worktypes/index.ts';
import type { TaskAddress } from '../repo/tasks.ts';
import { insertPlanned, resolveService } from './insert.ts';
import { dueAt } from './rules.ts';

const DAY_MIN = 24 * 60;

export interface MeterTaskInput {
  /** Номер события «прибор молчит» — повтор не создаст вторую задачу. */
  sourceId: string;
  receivedAt: string;
  workTypeId: string | null;
  title: string;
  description: string;
  address: TaskAddress;
  /** quiet — только учёт: без доставки, подъёма и «возможной аварии». */
  quiet: boolean;
}

/**
 * Вид работ из настроек учёта; не задан — служба по умолчанию и пометка meter_outage (нужен человек).
 * «Только учёт» тоже ждёт человека: задача видна в очереди, но никому не доставляется.
 */
export async function taskFromMeter(db: PoolClient, orgId: string, actorId: string | null, m: MeterTaskInput): Promise<string> {
  const wt = m.workTypeId ? await getWorkType(db, m.workTypeId) : null;
  const service = await resolveService(db, wt);
  return insertPlanned(db, orgId, actorId, {
    workTypeId: wt?.id ?? null, service, title: m.title, description: m.description, address: m.address,
    applicantPhone: null, source: { kind: 'meter', externalId: m.sourceId },
    dueAt: dueAt(new Date(m.receivedAt), wt?.dueMinutes ?? DAY_MIN), receivedAt: m.receivedAt, externalDueAt: null,
    attention: wt && !m.quiet ? undefined : 'meter_outage', quiet: m.quiet,
  });
}
