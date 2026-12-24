// Общая подготовка проверок подбора: служба, люди, смены. Данные выдуманные.
import { withOrg } from '../db/pool.ts';
import { seedOrg, setupDb, type Reply, type TestDb } from './db.ts';
import { runDispatchFor } from '../modules/tasks/index.ts';

const H = 3_600_000;

export class Kit {
  t!: TestDb;
  orgId = '';
  ids: Record<string, string> = {};
  readonly names: string[];
  constructor(names: string[]) {
    this.names = names;
  }

  call = (who: string, method: string, path: string, body?: unknown): Promise<Reply> => this.t.api.call(who, method, path, body);
  inOrg = <T>(fn: Parameters<typeof withOrg<T>>[2]) => withOrg(this.t.appPool, this.orgId, fn);
  /** Прогон фоновой раздачи только своей организации, minutes — на сколько минут позже настоящего времени. */
  run = (minutes = 0) => runDispatchFor(this.t.appPool, this.orgId, new Date(Date.now() + minutes * 60_000));

  async person(name: string, roles: string[], position?: string, specialties: string[] = []) {
    const memberships = position ? [{ serviceId: this.ids.svc, position }] : [];
    const id = (await this.call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
    await this.t.api.enroll('admin', id, name);
    if (specialties.length) await this.call('admin', 'PUT', `/people/${id}/specialties`, { specialties });
    return (this.ids[name] = id);
  }

  async shift(name: string, fromHours: number, toHours: number, serviceId = this.ids.svc) {
    const iso = (h: number) => new Date(Date.now() + h * H).toISOString();
    const r = await this.call('admin', 'POST', `/services/${serviceId}/duty`, { personId: this.ids[name], startsAt: iso(fromHours), endsAt: iso(toHours) });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  }

  async start(title: string) {
    this.t = await setupDb();
    await seedOrg(this.t, title);
    const svc = await this.call('admin', 'POST', '/services', { title: 'Участок', deliveryMode: 'on_duty' });
    this.ids.svc = svc.body.id;
    this.orgId = svc.body.orgId;
    await this.call('admin', 'PATCH', '/settings', { taskOffers: true });
    for (const n of this.names) await this.person(n, ['worker'], 'worker', ['plumber']);
    await this.person('chief', ['chief'], 'chief');
    await this.person('disp', ['dispatcher']);
    this.ids.wt = await this.work({ code: 'leak', specialties: ['plumber'] });
  }

  async work(f: object) {
    const r = await this.call('admin', 'POST', '/work-types', { title: 'Течь', dueMinutes: 4320, serviceId: this.ids.svc, ...f });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return r.body.id as string;
  }

  /** Новая заявка от диспетчера; run — сразу раздать. */
  async task(f: object = {}, run = true) {
    const r = await this.call('disp', 'POST', '/tasks', { workTypeId: this.ids.wt, title: 'Течь', address: { text: `ул. Тест, ${Math.random()}`, premise: 'кв. 5' }, ...f });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    if (run) await this.run();
    return this.get(r.body.id);
  }

  get = async (id: string) => (await this.call('disp', 'GET', `/tasks/${id}`)).body;
  offers = async (id: string) => (await this.call('disp', 'GET', `/tasks/${id}/offers`)).body.items as { personId: string; status: string; reason: string | null }[];
  /** Кому предложено и ещё ждём ответа — именами. */
  async pending(id: string): Promise<string[]> {
    const name = new Map(Object.entries(this.ids).map(([k, v]) => [v, k]));
    return (await this.offers(id)).filter((o) => o.status === 'offered').map((o) => name.get(o.personId)!).sort();
  }
  /** Последнее предложение этому человеку; не предлагали — номер, которого нет. */
  async offerId(who: string, id: string): Promise<string> {
    const { rows } = await this.t.admin.query(
      'select id from core.task_offers where task_id = $1 and person_id = $2 order by cycle desc limit 1', [id, this.ids[who]]);
    return rows[0]?.id ?? '00000000-0000-4000-8000-000000000000';
  }
  /** Ответ на последнее предложение; offerId — на то, что было на старой карточке. */
  accept = async (who: string, id: string, offerId?: string) =>
    this.call(who, 'POST', `/tasks/${id}/offer/accept`, { offerId: offerId ?? (await this.offerId(who, id)) });
  decline = async (who: string, id: string, reason = 'busy', offerId?: string, comment?: string) =>
    this.call(who, 'POST', `/tasks/${id}/offer/decline`, { offerId: offerId ?? (await this.offerId(who, id)), reason, comment });
  async alerts(id: string): Promise<string[]> {
    const { rows } = await this.t.admin.query(
      `select details->>'reason' as r from audit.journal where object_id = $1 and action = 'tasks.dispatch_alerted' order by created_at`, [id]);
    return rows.map((x) => x.r);
  }
  /** Очистить стол: открытые заявки отменить, чтобы загрузка следующей проверки считалась с нуля. */
  async clear() {
    const { rows } = await this.t.admin.query(`select id from core.tasks where org_id = $1 and status in ('new','assigned','in_progress')`, [this.orgId]);
    for (const x of rows) await this.call('disp', 'POST', `/tasks/${x.id}/cancel`, { reason: 'проверка' });
    // Аварию через ядро не отменить, взятую заявку — тоже не всегда: остаток снимается прямо в базе.
    await this.t.admin.query(`update core.tasks set status = 'cancelled' where org_id = $1 and status in ('new','assigned','in_progress')`, [this.orgId]);
    await this.t.admin.query(`delete from core.task_offers where org_id = $1`, [this.orgId]);
  }
}
