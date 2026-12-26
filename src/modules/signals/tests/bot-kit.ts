// Подготовка проверок «житель пишет боту — тревога у диспетчера»: дома, словарь тем, ключи бота и агента. Данные выдуманные.
import { issueAgentKey } from '../../auth/index.ts';
import { Resident } from '../../../testing/resident.ts';
import { Kit } from './kit.ts';

export interface BotKit {
  k: Kit;
  bot: string;
  agent: string;
  /** Новый житель в личном чате с ботом. */
  someone: () => Resident;
  /** Кому ушло на телефон об авариях через столько минут. */
  emergencies: (afterMin?: number) => Promise<string[]>;
  /** Все аварийные сигналы об этой заявке, от первого. */
  live: (taskId: string) => Promise<{ id: string; step: number; accepted_by: string | null; ended_at: Date | null; end_reason: string | null }[]>;
  /** Заявка больше не мешает следующим проверкам. */
  over: (taskId: string) => Promise<unknown>;
}

/** Дежурный диспетчер duty на смене, второй диспетчер next, начальник службы chief, работник worker; дома 15 и 17 одной службы. */
export async function botKit(name: string): Promise<BotKit> {
  const k = await Kit.create(name);
  await k.person('duty', ['dispatcher']);
  await k.person('next', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
  const bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  const agent = (await issueAgentKey(k.t.appPool, k.orgId, 'агент')).token;
  const items = ['15', '17'].map((number) => ({ externalId: `h${number}`, address: { text: `ул. Выдуманная, ${number}`, street: 'Выдуманная', number }, active: true }));
  await k.t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items }, agent);
  const { rows } = await k.sql(`update core.houses set service_id = $2 where org_id = $1 and address->>'number' in ('15', '17') returning id, address->>'number' as number`, [k.orgId, k.ids.svc]);
  for (const r of rows) k.ids[`h${r.number}`] = r.id;
  await k.call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'gas', workTypeId: k.ids.wt }] });
  return {
    k, bot, agent,
    someone: () => new Resident(k, bot),
    emergencies: async (afterMin = 0) => (await k.run(afterMin)).filter((x) => x.endsWith(':emergency')),
    live: async (taskId) => (await k.sql(
      `select s.id, s.step, s.accepted_by, s.ended_at, s.end_reason from core.signals s join core.tasks t on coalesce(t.emergency_group, t.id) = s.subject_id
       where t.id = $1 and s.kind = 'emergency' order by s.opened_at`, [taskId])).rows,
    over: (id) => k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [id]),
  };
}
