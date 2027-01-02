import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type pg from 'pg';
import { findOperation } from './contract/index.ts';
import type { ModuleContext } from './http/context.ts';
import { baseTrouble, HttpError } from './http/errors.ts';
import { whyFailed } from './http/failure.ts';
import { addJsonParser } from './http/json.ts';
import { contractSchema } from './http/schema.ts';
import { createAuthenticator } from './http/authenticate.ts';
import { addRateLimit, limitsFromEnv, type RateLimits } from './http/ratelimit.ts';
import { addTraffic, kindOf, requestIdOf, Traffic } from './http/traffic.ts';
import {
  authRoutes,
  defaultIdentityProvider,
  noIdentityProvider,
  type IdentityProvider,
} from './modules/auth/index.ts';
import { appVersionRoutes, policyFromEnv, updateRequired, type AppVersion } from './modules/appversion/index.ts';
import { channelRoutes } from './modules/channel/index.ts';
import { dangersRoutes } from './modules/dangers/index.ts';
import { integrationRoutes } from './modules/integration/index.ts';
import { journalRoutes } from './modules/journal/index.ts';
import { debtsRoutes } from './modules/debts/index.ts';
import { healthRoutes } from './modules/health/index.ts';
import { peopleRoutes } from './modules/people/index.ts';
import { pushRoutes } from './modules/push/index.ts';
import { authorize, rightsRoutes, runAs, scopeOf, type Principal } from './modules/rights/index.ts';
import { getOrgSettings, settingsRoutes } from './modules/settings/index.ts';
import { housesRoutes } from './modules/houses/index.ts';
import { houseNowRoutes } from './modules/housenow/index.ts';
import { partnersRoutes } from './modules/partners/index.ts';
import { referenceRoutes } from './modules/reference/index.ts';
import { noticesRoutes } from './modules/notices/index.ts';
import { outagesRoutes } from './modules/outages/index.ts';
import { servicesRoutes } from './modules/services/index.ts';
import { signalsRoutes } from './modules/signals/index.ts';
import { connectReasons } from './jobs/absence-reasons.ts';
import { connectOfferWithdrawal } from './jobs/leaving.ts';
import { connectShiftMoves } from './jobs/moving.ts';
import { connectOfferSwitches } from './jobs/offers-off.ts';
import { connectReportSignals } from './jobs/report-signals.ts';
import { tasksRoutes } from './modules/tasks/index.ts';
import { workTypesRoutes } from './modules/worktypes/index.ts';
import { accountsRoutes } from './modules/accounts/index.ts';
import { readingsRoutes } from './modules/readings/index.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    operationId?: string;
  }
  interface FastifyRequest {
    principal: Principal | null;
    /** Право debts.view: суммы долгов в задачах видны (http/context.ts). */
    seesDebts: boolean;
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
  /** Версии приложения (обязательное обновление). По умолчанию — из окружения. */
  appVersion?: AppVersion;
  /** Пределы частоты по адресу. По умолчанию — из окружения. */
  rateLimits?: RateLimits;
  /** Каким прокси верить в X-Forwarded-For (TRUST_PROXY: адреса или сети через запятую). */
  trustProxy?: string | boolean;
  /** Счёт запросов для отчёта в журнале. */
  traffic?: Traffic;
}

const errorBody = (code: string, message: string, requestId: string) => ({ code, message, requestId });

function addAccessHooks(app: FastifyInstance, authenticate: (r: FastifyRequest) => Promise<Principal | null>) {
  app.decorateRequest('principal', null);
  app.decorateRequest('seesDebts', false);
  app.addHook('onRequest', async (request) => {
    // Проверка «живо ли ядро» от входа не зависит: при зависшей базе ключ проверялся бы дольше, чем ждут ответа.
    if (request.routeOptions.config.operationId === 'getHealth') return;
    request.principal = await authenticate(request);
    request.seesDebts = request.principal !== null && scopeOf(request.principal, 'debts.view') === 'org';
  });
  app.addHook('preHandler', async (request, reply) => {
    if (request.is404) return;
    const operationId = request.routeOptions.config.operationId;
    const decision = authorize(request.principal, operationId ? findOperation(operationId) : undefined);
    if (!decision.ok) return reply.code(decision.status).send(errorBody(decision.code, decision.message, request.id));
  });
  // Дальше запрос идёт от имени этого человека: журнал сам отметит действия заместителя.
  app.addHook('preHandler', (request, _reply, done) => (request.principal ? runAs(request.principal.userId, done) : done()));
}

/** Устаревшая сборка приложения (заголовок X-App-Build ниже минимальной) — 426 до входа и проверки прав. */
function addVersionHook(app: FastifyInstance, policy: AppVersion) {
  app.addHook('onRequest', async (request, reply) => {
    if (!updateRequired(policy, request.headers['x-app-build'], request.routeOptions.config.operationId)) return;
    const message = 'Эта версия приложения устарела. Установите обновление';
    return reply.code(426).send({ ...errorBody('app_update_required', message, request.id), update: policy });
  });
}

const CLIENT_CODES: Record<number, [string, string]> = {
  413: ['too_large', 'Файл больше допустимого'],
  415: ['unsupported_media_type', 'Не тот вид файла'],
};

function addErrorHandlers(app: FastifyInstance, traffic: Traffic) {
  app.setNotFoundHandler((request, reply) => reply.code(404).send(errorBody('not_found', 'Не найдено', request.id)));
  app.setErrorHandler((err: { statusCode?: number }, request, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ ...errorBody(err.code, err.message, request.id), ...(err.dangerHeard && { dangerHeard: true }) });
    const busy = baseTrouble(err, request.method);
    if (busy) {
      traffic.line(`База не отвечает: ${kindOf(request)} (${request.id}): ${whyFailed(err)}`);
      return reply.code(503).header('retry-after', '5').send(errorBody('busy', busy, request.id));
    }
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) process.stderr.write(`Ошибка сервера: ${kindOf(request)} (${request.id}): ${whyFailed(err)}\n`);
    const [code, message] = status === 500 ? ['internal', 'Ошибка сервера'] : (CLIENT_CODES[status] ?? ['bad_request', 'Неверный запрос']);
    return reply.code(status).send(errorBody(code, message, request.id));
  });
}

/** Ядро останавливается. Начатые запросы отвечают и закрывают за собой соединение: свободное, но открытое, держало бы остановку. */
function stoppingOf(app: FastifyInstance): AbortSignal {
  const stop = new AbortController();
  app.addHook('preClose', async () => stop.abort());
  app.addHook('onSend', async (_request, reply) => {
    if (stop.signal.aborted) reply.header('connection', 'close');
  });
  return stop.signal;
}

export function buildApp(opts: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false, ajv: { customOptions: { strict: false } }, trustProxy: opts.trustProxy ?? false, genReqId: requestIdOf });
  const traffic = opts.traffic ?? new Traffic();
  const ctx: ModuleContext = { pool: opts.pool ?? null, stopping: stoppingOf(app) };
  app.addSchema(contractSchema());
  addJsonParser(app);
  addTraffic(app, traffic);
  const policy = opts.appVersion ?? policyFromEnv();
  addVersionHook(app, policy);
  addRateLimit(app, opts.rateLimits ?? limitsFromEnv());
  const identity = opts.identity ?? (ctx.pool ? defaultIdentityProvider(ctx.pool) : noIdentityProvider);
  addAccessHooks(app, opts.authenticate ?? createAuthenticator(ctx.pool, identity));
  addErrorHandlers(app, traffic);
  app.register(healthRoutes, { version: opts.version ?? 'dev', pingDb: opts.pingDb });
  app.register(rightsRoutes, { ...ctx, features: async (db) => {
    const s = await getOrgSettings(db);
    return { messengerLogin: s.messengerLogin, aiSuggestions: s.aiSuggestions, residentReplies: s.residentReplies,
      residentAccounts: s.residentAccounts, meterReminders: s.meterReminders, readingsExport: s.readingsExport };
  } });
  app.register(appVersionRoutes, { policy });
  app.register(pushRoutes, ctx);
  app.register(journalRoutes, ctx);
  app.register(debtsRoutes, ctx);
  app.register(authRoutes, ctx);
  app.register(peopleRoutes, ctx);
  app.register(servicesRoutes, ctx);
  app.register(workTypesRoutes, ctx);
  app.register(tasksRoutes, ctx);
  connectReportSignals();
  connectOfferWithdrawal();
  connectShiftMoves();
  connectReasons();
  connectOfferSwitches();
  app.register(signalsRoutes, ctx);
  app.register(dangersRoutes, ctx);
  app.register(integrationRoutes, ctx);
  app.register(settingsRoutes, ctx);
  app.register(noticesRoutes, ctx);
  app.register(outagesRoutes, ctx);
  app.register(housesRoutes, ctx);
  app.register(houseNowRoutes, ctx);
  app.register(partnersRoutes, ctx);
  app.register(channelRoutes, ctx);
  app.register(referenceRoutes, ctx);
  app.register(accountsRoutes, ctx);
  app.register(readingsRoutes, ctx);
  return app;
}
