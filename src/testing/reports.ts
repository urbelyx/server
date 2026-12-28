// Общая подготовка проверок отчётов с телефона. Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Reply, TestDb } from './db.ts';

export const usePhotosDir = () => (process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'report-photos-')));

export const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0, n, 0xff, 0xd9])]);

export interface World {
  s1: string;
  s2: string;
  wt: string;
  wt2: string;
  w1: string;
  w2: string;
  chief: string;
  master: string;
}

export class Scene {
  readonly t: TestDb;
  world!: World;
  constructor(t: TestDb) {
    this.t = t;
  }

  call = (who: string, method: string, path: string, body?: unknown): Promise<Reply> => this.t.api.call(who, method, path, body);

  async person(name: string, roles: string[], memberships: object[]): Promise<string> {
    const id = (await this.call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
    await this.t.api.enroll('admin', id, name);
    return id;
  }

  async build(): Promise<World> {
    const service = async (title: string) => (await this.call('admin', 'POST', '/services', { title, deliveryMode: 'manual' })).body.id as string;
    const s1 = await service('ЖЭУ 1');
    const s2 = await service('ЖЭУ 2');
    const type = async (code: string, title: string) =>
      (await this.call('admin', 'POST', '/work-types', { code, title, dueMinutes: 120, serviceId: s1 })).body.id as string;
    this.world = {
      s1, s2, wt: await type('leak', 'Течь'), wt2: await type('clog', 'Засор'),
      w1: await this.person('w1', ['worker'], [{ serviceId: s1, position: 'worker' }]),
      w2: await this.person('w2', ['worker'], [{ serviceId: s1, position: 'worker' }]),
      chief: await this.person('chief', ['chief'], [{ serviceId: s1, position: 'chief' }]),
      master: await this.person('master', ['master'], [{ serviceId: s1, position: 'master' }]),
    };
    await this.person('chief2', ['chief'], [{ serviceId: s2, position: 'chief' }]);
    await this.person('disp', ['dispatcher'], []);
    await this.person('director', ['director'], []);
    return this.world;
  }

  /** Заявка, назначенная работнику w1; возвращает карточку, какой он её видел. */
  async assigned(text = 'ул. Отчётная, 1') {
    const address = { text, premise: '5', entrance: '1' };
    const made = await this.call('disp', 'POST', '/tasks', { workTypeId: this.world.wt, title: 'Течь', description: 'Капает кран', address, applicantPhone: '+79990001122' });
    return (await this.call('disp', 'POST', `/tasks/${made.body.id}/assign`, { assigneeId: this.world.w1 })).body;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input(task: any, extra: object = {}) {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    return {
      id: randomUUID(), text: 'Заменил кран', photoIds: [] as string[], performedAt: ago(90), composedAt: ago(80), sentAt: ago(0),
      seen: { title: task.title, workTypeId: task.workTypeId, workTypeTitle: task.workTypeTitle, address: task.address, description: task.description },
      ...extra,
    };
  }

  send = (who: string, taskId: string, body: object) => this.call(who, 'POST', `/tasks/${taskId}/reports`, body);

  async photo(who: string, reportId: string, photoId: string, bytes = jpeg(1)): Promise<Reply> {
    await this.call(who, 'GET', '/me');
    const token = (this.t.api as unknown as { tokens: Map<string, string> }).tokens.get(who);
    const res = await this.t.api.app.inject({
      method: 'PUT', url: `/task-reports/${reportId}/photos/${photoId}`, payload: bytes,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'image/jpeg' },
    });
    return { status: res.statusCode, body: res.json() };
  }

  act = (who: string, reportId: string, action: string, body?: object) => this.call(who, 'POST', `/task-reports/${reportId}/${action}`, body);
  task = async (id: string) => (await this.call('disp', 'GET', `/tasks/${id}`)).body;
  history = async (id: string): Promise<string[]> =>
    (await this.call('disp', 'GET', `/tasks/${id}/history`)).body.items.map((i: { action: string }) => i.action);
}
