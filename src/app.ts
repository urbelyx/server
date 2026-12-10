import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { findOperation } from './contract/index.ts';
import { healthRoutes } from './modules/health/index.ts';
import { authorize, rightsRoutes, type Principal } from './modules/rights/index.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    operationId?: string;
  }
  interface FastifyRequest {
    principal: Principal | null;
  }
}

export interface AppOptions {
  version?: string;
  /** Вход. Пока не сделан — по умолчанию никого не пускает в закрытые запросы. */
  authenticate?: (request: FastifyRequest) => Promise<Principal | null>;
  pingDb?: () => Promise<void>;
}

function errorBody(code: string, message: string, requestId: string) {
  return { code, message, requestId };
}

export function buildApp(opts: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const authenticate = opts.authenticate ?? (async () => null);
  app.decorateRequest('principal', null);

  app.addHook('onRequest', async (request) => {
    request.principal = await authenticate(request);
  });

  app.addHook('preHandler', async (request, reply) => {
    if (request.is404) return;
    const operationId = request.routeOptions.config.operationId;
    const decision = authorize(request.principal, operationId ? findOperation(operationId) : undefined);
    if (!decision.ok) return reply.code(decision.status).send(errorBody(decision.code, decision.message, request.id));
  });

  app.setNotFoundHandler((request, reply) => reply.code(404).send(errorBody('not_found', 'Не найдено', request.id)));
  app.setErrorHandler((err: { statusCode?: number }, request, reply) => {
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    const code = status === 500 ? 'internal' : 'bad_request';
    return reply.code(status).send(errorBody(code, status === 500 ? 'Ошибка сервера' : 'Неверный запрос', request.id));
  });

  app.register(healthRoutes, { version: opts.version ?? 'dev', pingDb: opts.pingDb });
  app.register(rightsRoutes);
  return app;
}
