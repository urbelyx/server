// Организация с двумя участками, службой без домов и людьми с разными полномочиями. Данные выдуманные.
import { expect } from 'vitest';
import { seedOrg, setupDb, type TestDb } from './db.ts';
import { withOrg } from '../db/pool.ts';
import { issueAgentKey } from '../modules/auth/index.ts';
import { setOwnSections, setScopeRules } from '../modules/houses/index.ts';

const MIN = 60_000;
export const at = (min: number) => new Date(Date.now() + min * MIN).toISOString();
export const HOUSES = ['h1', 'h2', 'h3', 'h4'] as const;
type HouseKey = (typeof HOUSES)[number];

export class Kit {
  readonly t: TestDb;
  readonly orgId: string;
  readonly ids: Record<string, string> = {};
  private token = '';
  private n = 0;
  private constructor(t: TestDb, orgId: string) {
    this.t = t;
    this.orgId = orgId;
  }

  static async create(name: string): Promise<Kit> {
    const t = await setupDb();
    const k = new Kit(t, await seedOrg(t, name));
    k.token = (await issueAgentKey(t.appPool, k.orgId, 'агент')).token;
    for (const [key, title, isDefault] of [['a', 'Участок А', true], ['b', 'Участок Б', false], ['power', 'Электрослужба', false]] as const) {
      k.ids[key] = (await k.ok('admin', 'POST', '/services', { title, deliveryMode: 'manual', isDefault })).id;
    }
    k.ids.wt = (await k.ok('admin', 'POST', '/work-types', { code: 'no_water', title: 'Нет воды', dueMinutes: 240 })).id;
    const items = HOUSES.map((h, i) => ({ externalId: h, address: { text: `ул. Выдуманная, ${i + 15}`, street: 'Выдуманная', number: String(i + 15) }, active: true }));
    await k.agent('/integration/houses', items);
    for (const [i, h] of HOUSES.entries()) {
      const { rows } = await k.sql(`update core.houses set service_id = $3 where org_id = $1 and address->>'number' = $2 returning id`, [k.orgId, String(i + 15), i < 3 ? k.ids.a : k.ids.b]);
      k.ids[h] = rows[0].id;
    }
    await k.person('hr', ['personnel']);
    await k.person('disp', ['dispatcher']);
    return k;
  }

  sql = (q: string, args: unknown[] = []) => this.t.admin.query(q, args);
  call = (who: string, method: string, path: string, body?: unknown) => this.t.api.call(who, method, path, body);
  close = () => this.t.close();

  /** Успешный запрос — сразу тело ответа. */
  async ok(who: string, method: string, path: string, body?: unknown) {
    const r = await this.call(who, method, path, body);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return r.body;
  }

  async person(name: string, roles: string[], serviceId?: string, position = 'chief'): Promise<void> {
    const memberships = serviceId ? [{ serviceId, position }] : [];
    this.ids[name] = (await this.ok('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).id;
    await this.t.api.enroll('admin', this.ids[name], name);
  }

  give = (name: string, kind: string, serviceId: string | null) =>
    this.ok('hr', 'POST', '/delegations', { personId: this.ids[name], kind, serviceId, reason: 'Распоряжение (проверка)' });

  async powers(name: string, serviceId: string | null): Promise<void> {
    for (const kind of ['outage_register', 'outage_confirm', 'outage_close']) await this.give(name, kind, serviceId);
  }

  place = (h: HouseKey, part: { entrances?: string[]; risers?: string[] } = {}) => ({ houseId: this.ids[h], ...part });

  input = (houses: object[], extra: object = {}) => ({
    resource: 'cold_water', kind: 'emergency', reason: 'Порыв на вводе', source: { kind: 'dispatcher' }, actualStartAt: at(-60), places: houses, ...extra,
  });

  /** Подтверждённое отключение. */
  async outage(who: string, houses: object[], extra: object = {}) {
    const o = await this.ok(who, 'POST', '/outages', this.input(houses, extra));
    return this.ok(who, 'POST', `/outages/${o.id}/confirm`, {});
  }

  private agent(path: string, items: object[], readAt = new Date().toISOString()) {
    return this.t.api.raw('POST', path, { connector: 'accounting', readAt, items }, this.token);
  }

  /** Звонок внешней системы. */
  async phone(h: HouseKey, text: string, extra: object = {}): Promise<{ id: string; reply: Record<string, unknown> }> {
    const externalId = (extra as { externalId?: string }).externalId ?? `c${++this.n}`;
    const item = {
      externalId, receivedAt: at(-1), topicCode: 'ВОДА', topicText: 'Вода', text, applicantPhone: '+70000000000',
      address: { text: 'ул. Выдуманная', houseExternalId: h, premise: '7' }, state: 'transferred', ...extra,
    };
    const r = await this.agent('/integration/calls', [item]);
    expect(r.body.rejected, JSON.stringify(r.body)).toEqual([]);
    const { rows } = await this.sql(`select task_id, notice_id from integration.calls where org_id = $1 and external_id = $2`, [this.orgId, externalId]);
    return { id: rows[0].task_id ?? rows[0].notice_id, reply: r.body };
  }
  /** Дом другой организации с проверенным телефоном; обычные заявки чужих домов — диспетчеру. Остальные дома перестают быть своими. */
  async foreignHouse(h: HouseKey): Promise<void> {
    await withOrg(this.t.appPool, this.orgId, async (db) => {
      await setOwnSections(db, this.orgId, ['Район 1']);
      await setScopeRules(db, this.orgId, { foreignToDispatcher: true });
    });
    const partner = await this.ok('admin', 'POST', '/partners', { title: 'УК «Пример»', kinds: ['house_service'], phone: '0-00-02' });
    await this.ok('admin', 'PATCH', `/partners/${partner.id}`, { contactChecked: true });
    await this.ok('disp', 'POST', `/houses/${this.ids[h]}/owner`, { kind: 'partner', partnerId: partner.id, basis: 'Проверка' });
  }
  task = (id: string, who = 'disp') => this.ok(who, 'GET', `/tasks/${id}`);
}
