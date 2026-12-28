// Подготовка проверок сигналов: выдуманная организация, телефоны, свои часы.
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, type TestDb } from '../../../testing/db.ts';
import type { Sender } from '../../push/index.ts';
import { taskFromCall } from '../../tasks/index.ts';
import { runForOrg } from '../service/run.ts';

const MIN = 60_000;
const quiet = { warn: () => undefined };

export class Kit {
  readonly sent: { who: string; data: Record<string, string> }[] = [];
  readonly ids: Record<string, string> = {};
  orgId = '';
  /** Firebase недоступен. */
  broken = false;
  private calls = 0;
  readonly t: TestDb;
  private constructor(t: TestDb) {
    this.t = t;
  }

  static async create(name: string): Promise<Kit> {
    const k = new Kit(await setupDb());
    k.orgId = await seedOrg(k.t, name);
    k.ids.desk = (await k.call('admin', 'POST', '/services', { title: 'Диспетчерская', deliveryMode: 'manual', isDefault: true })).body.id;
    k.ids.svc = (await k.call('admin', 'POST', '/services', { title: 'ЖЭУ сигналы', deliveryMode: 'manual' })).body.id;
    k.ids.wt = (await k.call('admin', 'POST', '/work-types', { code: 'sg1', title: 'Отопление', dueMinutes: 120, serviceId: k.ids.svc })).body.id;
    k.ids.wt2 = (await k.call('admin', 'POST', '/work-types', { code: 'sg2', title: 'Двери', dueMinutes: 120, serviceId: k.ids.svc })).body.id;
    const house = await k.t.admin.query(`insert into core.houses (org_id, address) values ($1, '{"text":"ул. Выдуманная, 1"}') returning id`, [k.orgId]);
    k.ids.house = house.rows[0].id;
    await k.anyTime();
    return k;
  }

  call = (who: string, method: string, path: string, body?: unknown) => this.t.api.call(who, method, path, body);
  close = () => this.t.close();
  sql = (text: string, values: unknown[] = []) => this.t.admin.query(text, values);

  /** Рабочее время — всегда: проверки не зависят от дня и часа запуска. */
  async anyTime(): Promise<void> {
    await this.setRules((r) => ({ ...r, workHours: { ...(r.workHours as object), mode: 'always' } }));
  }

  async setRules(change: (r: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    const { signalRules } = (await this.call('admin', 'GET', '/settings')).body;
    const res = await this.call('admin', 'PATCH', '/settings', { signalRules: change(signalRules) });
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  }

  async person(name: string, roles: string[], position?: 'worker' | 'master' | 'chief', serviceId = this.ids.svc!, phone = true): Promise<string> {
    const at = position ? [{ serviceId, position }] : roles[0] === 'dispatcher' ? [{ serviceId: this.ids.desk, position: 'worker' }] : [];
    const id = (await this.call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships: at })).body.id;
    await this.t.api.enroll('admin', id, name);
    if (phone) await this.call(name, 'PUT', '/me/device', { provider: 'fcm', token: `${this.t.api.prefix}.${name}-token-${'a'.repeat(20)}` });
    return (this.ids[name] = id);
  }

  shift = (name: string, fromMin: number, toMin: number) => this.sql(
    `insert into core.duty_shifts (org_id, service_id, person_id, starts_at, ends_at)
     values ($1, $2, $3, now() + make_interval(mins => $4), now() + make_interval(mins => $5))`, [this.orgId, this.ids.desk, this.ids[name], fromMin, toMin]);
  absent = (name: string) => this.sql(
    `insert into core.absences (org_id, person_id, kind, starts_at, ends_at) values ($1, $2, 'sick', now() - interval '1 hour', now() + interval '30 days')`,
    [this.orgId, this.ids[name]]);
  back = (name: string) => this.sql(`delete from core.absences where person_id = $1`, [this.ids[name]]);

  /** Звонок из внешней системы; без вида работ — тема не распознана. */
  phoneCall = (text: string, workTypeId: string | null = null, houseId: string | null = this.ids.house!,
    state: 'transferred' | 'dispatcher_closed' = 'transferred', agoMs = 0, history = false) =>
    withOrg(this.t.appPool, this.orgId, (db) => taskFromCall(db, this.orgId, null as unknown as string, {
      sourceId: `accounting:${this.calls++}`, receivedAt: new Date(Date.now() - agoMs).toISOString(), workTypeId, serviceId: workTypeId ? this.ids.svc! : null,
      topicLabel: workTypeId ? 'Отопление' : 'Прочее', text, address: { text: 'ул. Выдуманная, 1', houseId }, applicantPhone: null, externalDueAt: null, state, history,
    }, null)).then((r) => r.taskId);

  /** Свой дом для одной проверки: чужие обращения в его счёт не попадают. */
  async home(text = 'ул. Выдуманная, 77') {
    const id = (await this.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [this.orgId, { text }])).rows[0].id as string;
    return {
      id, text, call: (words: string, wt = this.ids.wt!) => this.phoneCall(words, wt, id),
      done: () => this.sql(`update core.tasks set status = 'closed', closed_at = now() where house_id = $1`, [id]),
    };
  }

  /** Кому ушло на телефон об авариях через столько минут. */
  emergencies = async (afterMin = 0) => (await this.run(afterMin)).filter((x) => x.endsWith(':emergency'));

  /** Опасности заявки, идущие и прошлые, глазами диспетчера. */
  dangers = async (taskId: string, who = 'duty') => (await this.call(who, 'GET', `/tasks/${taskId}/dangers`)).body.items;

  /** Проверка сигналов через столько минут от сейчас ('as_scheduled' — время берёт само ядро, как в работе). Возвращает, кому что ушло на телефон. */
  async run(afterMin: number | 'as_scheduled' = 0): Promise<string[]> {
    this.sent.length = 0;
    const sender: Sender = {
      send: async (m) => {
        if (this.broken) throw new Error('нет связи');
        this.sent.push({ who: m.token.split('-token-')[0]!.split('.')[1]!, data: m.data });
        return { ok: true };
      },
    };
    await runForOrg(this.t.appPool, this.orgId, sender, quiet, afterMin === 'as_scheduled' ? undefined : new Date(Date.now() + afterMin * MIN));
    return this.sent.filter((s) => s.data.type !== 'digest').map((s) => `${s.who}:${s.data.signalKind}`).sort();
  }

  /** Карточка заявки, какой её видит диспетчер. */
  task = async (id: string, who = 'duty') => (await this.call(who, 'GET', `/tasks/${id}`)).body;

  /** Карточка аварийного сигнала этой задачи (или её группы), какой её видит человек. */
  card = async (taskId: string, who = 'duty') => {
    const s = (await this.sql(`select s.id from core.signals s join core.tasks t on coalesce(t.emergency_group, t.id) = s.subject_id
      where t.id = $1 and s.kind = 'emergency' order by s.opened_at desc limit 1`, [taskId])).rows[0];
    const all = [...(await this.call(who, 'GET', '/signals?scope=all')).body.items, ...(await this.call(who, 'GET', '/signals?scope=all&state=ended')).body.items];
    return all.find((x: { id: string }) => x.id === s?.id);
  };
  /** «Авария устранена» или «Не авария» по свежей карточке: обо всех опасностях сразу или только о названных видах. */
  end = async (taskId: string, how: 'resolve' | 'dismiss' = 'resolve', { kinds, ...body }: { kinds?: string[] } & Record<string, unknown> = {}, who = 'duty') => {
    const c = await this.card(taskId);
    const dangers = c.dangers.filter((d: { kind: string }) => !kinds || kinds.includes(d.kind)).map((d: { id: string }) => d.id);
    return this.call(who, 'POST', `/signals/${c.id}/${how}`, { dangersVersion: c.dangersVersion, basis: 'Проверили на месте', ...(dangers.length ? { dangers } : {}), ...body });
  };

  signal = async (kind: string, taskId?: string) => (await this.sql(
    `select id, step, reports, accepted_by, accepted_at, ended_at, end_reason, unreached, no_duty, handover_from, next_at from core.signals
     where org_id = $1 and kind = $2 and ($3::uuid is null or task_id = $3) order by opened_at desc limit 1`, [this.orgId, kind, taskId ?? null])).rows[0];
}
