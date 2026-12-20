import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type pg from 'pg';
import { findOperation } from './contract/index.ts';
import type { ModuleContext } from './http/context.ts';
import { HttpError } from './http/errors.ts';
import { contractSchema } from './http/schema.ts';
import { createAuthenticator } from './http/authenticate.ts';
import {
  authRoutes,
  defaultIdentityProvider,
  noIdentityProvider,
  type IdentityProvider,
} from './modules/auth/index.ts';
import { channelRoutes } from './modules/channel/index.ts';
import { integrationRoutes } from './modules/integration/index.ts';
import { meteringModuleRoutes } from './modules/metering/index.ts';
import { healthRoutes } from './modules/health/index.ts';
import { peopleRoutes } from './modules/people/index.ts';
import { authorize, rightsRoutes, type Principal } from './modules/rights/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { housesRoutes } from './modules/houses/index.ts';
import { referenceRoutes } from './modules/reference/index.ts';
import { noticesRoutes } from './modules/notices/index.ts';
import { servicesRoutes } from './modules/services/index.ts';
import { tasksRoutes } from './modules/tasks/index.ts';
import { workTypesRoutes } from './modules/worktypes/index.ts';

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
  pool?: pg.Pool | null;
  /** Способ входа. По умолчанию — логин и пароль (ключ из POST /auth/login) и ключи агентов. */
  identity?: IdentityProvider;
  /** Замена всего входа — только для проверок без базы. */
  authenticate?: (request: FastifyRequest) => Promise<Principal | null>;
  pingDb?: () => Promise<void>;
}

const errorBody = (code: string, message: string, requestId: string) => ({ code, message, requestId });

function addAccessHooks(app: FastifyInstance, authenticate: (r: FastifyRequest) => Promise<Principal | null>) {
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
}

function addErrorHandlers(app: FastifyInstance) {
  app.setNotFoundHandler((request, reply) => reply.code(404).send(errorBody('not_found', 'Не найдено', request.id)));
  app.setErrorHandler((err: { statusCode?: number }, request, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send(errorBody(err.code, err.message, request.id));
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) request.log.error({ err }, 'ошибка сервера');
    const code = status === 500 ? 'internal' : 'bad_request';
    return reply.code(status).send(errorBody(code, status === 500 ? 'Ошибка сервера' : 'Неверный запрос', request.id));
  });
}

export function buildApp(opts: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false, ajv: { customOptions: { strict: false } } });
  const ctx: ModuleContext = { pool: opts.pool ?? null };
  app.addSchema(contractSchema());
  const identity = opts.identity ?? (ctx.pool ? defaultIdentityProvider(ctx.pool) : noIdentityProvider);
  addAccessHooks(app, opts.authenticate ?? createAuthenticator(ctx.pool, identity));
  addErrorHandlers(app);
  app.register(healthRoutes, { version: opts.version ?? 'dev', pingDb: opts.pingDb });
  app.register(rightsRoutes);
  app.register(authRoutes, ctx);
  app.register(peopleRoutes, ctx);
  app.register(servicesRoutes, ctx);
  app.register(workTypesRoutes, ctx);
  app.register(tasksRoutes, ctx);
  app.register(integrationRoutes, ctx);
  app.register(meteringModuleRoutes, ctx);
  app.register(settingsRoutes, ctx);
  app.register(noticesRoutes, ctx);
  app.register(housesRoutes, ctx);
  app.register(channelRoutes, ctx);
  app.register(referenceRoutes, ctx);
  return app;
}
