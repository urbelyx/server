import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.ts';
import { draftOperationIds, loadContract } from '../index.ts';

interface Route {
  method: string;
  url: string;
  operationId?: string;
}

async function collectRoutes(): Promise<Route[]> {
  const routes: Route[] = [];
  const app = buildApp();
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) {
      if (method !== 'HEAD') routes.push({ method, url: r.url, operationId: r.config?.operationId });
    }
  });
  await app.ready();
  return routes;
}

const toFastify = (path: string) => path.replace(/\{(\w+)\}/g, ':$1');

describe('ядро соответствует договору', () => {
  it('у каждого запроса ядра есть operationId из договора с тем же путём', async () => {
    const ops = loadContract().operations;
    for (const r of await collectRoutes()) {
      const op = ops.find((o) => o.operationId === r.operationId);
      expect(op, `${r.method} ${r.url} нет в договоре`).toBeDefined();
      expect(`${op!.method} ${toFastify(op!.path)}`).toBe(`${r.method} ${r.url}`);
    }
  });

  it('все запросы договора, кроме черновиков, сделаны в ядре', async () => {
    const done = new Set((await collectRoutes()).map((r) => r.operationId));
    const drafts = draftOperationIds();
    const missing = loadContract().operations.filter((o) => !drafts.has(o.operationId) && !done.has(o.operationId));
    expect(missing.map((o) => o.operationId)).toEqual([]);
  });
});
