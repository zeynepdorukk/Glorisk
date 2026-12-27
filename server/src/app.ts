/**
 * Hono application assembly. Business logic lives in modules/*;
 * this file only wires cross-cutting concerns (deps, request ids,
 * structured request logging, principal/org context, error shape)
 * and mounts the module routers under /v1.
 *
 * Error contract for every failure:
 *   { "error": { "code": string, "message": string,
 *                "details"?: unknown, "requestId": string } }
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';

import { attachOrgContext, attachPrincipal } from './auth/middleware.js';
import type { ServerConfig } from './config.js';
import type { AppVariables, Principal } from './context.js';
import type { Repositories } from './db/types.js';
import { AppError, notFound } from './errors.js';
import { createLogger, type Logger } from './logger.js';
import { aiRoutes } from './modules/ai/routes.js';
import { createAiProvider, type AiProvider } from './modules/ai/provider.js';
import { approvalRoutes } from './modules/approvals/routes.js';
import { commerceRoutes } from './modules/commerce/routes.js';
import { gloriskRoutes } from './modules/glorisk/routes.js';
import { identityRoutes } from './modules/identity/routes.js';
import { ingestionRoutes } from './modules/ingestion/routes.js';
import { profitRoutes } from './modules/profit/routes.js';
import { reportRoutes } from './modules/reports/routes.js';

type AppEnv = { Variables: AppVariables };

export interface AppDeps {
  config: ServerConfig;
  repos: Repositories;
  ai?: AiProvider;
  log?: Logger;
  /**
   * Builds per-request repositories bound to the caller's identity
   * (Postgres adapter in production wiring). When absent, the
   * singleton `repos` serves every request (memory/file adapters).
   */
  createReposForRequest?: (principal: Principal) => Repositories;
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const baseLog = deps.log ?? createLogger();
  const ai = deps.ai ?? createAiProvider(deps.config);

  app.use('*', async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set('config', deps.config);
    c.set('repos', deps.repos);
    c.set('ai', ai);
    c.set('requestId', requestId);
    c.set('log', baseLog.child({ requestId }));
    c.header('x-request-id', requestId);
    c.header('x-content-type-options', 'nosniff');
    if (c.req.path.startsWith('/v1/')) c.header('cache-control', 'no-store');
    const start = Date.now();
    await next();
    c.var.log.info('request', {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Date.now() - start,
      userId: c.var.principal?.userId ?? null,
      orgId: c.req.param('orgId') ?? null,
    });
  });

  // Browser clients on another origin (Vite dev / Pages frontend) send
  // Bearer JSON requests, so preflight must allow those headers.
  app.use(
    '*',
    cors({
      origin: deps.config.corsOrigins,
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type'],
      maxAge: 600,
    }),
  );

  app.use('*', attachPrincipal);
  app.use('*', async (c, next) => {
    if (deps.createReposForRequest && c.var.principal) {
      c.set('repos', deps.createReposForRequest(c.var.principal));
    }
    await next();
  });
  app.use('/v1/orgs/:orgId', attachOrgContext);
  app.use('/v1/orgs/:orgId/*', attachOrgContext);

  app.get('/health', (c) =>
    c.json({ status: 'ok', service: 'glorisk-api', aiProvider: ai.name, model: ai.model }),
  );

  app.route('/v1', identityRoutes());
  app.route('/v1', gloriskRoutes());
  app.route('/v1', profitRoutes());
  app.route('/v1', commerceRoutes());
  app.route('/v1', approvalRoutes());
  app.route('/v1', aiRoutes());
  app.route('/v1', reportRoutes());
  app.route('/v1', ingestionRoutes());

  app.notFound(() => {
    throw notFound('Route');
  });

  app.onError((error, c) => {
    const requestId = c.var.requestId ?? 'unknown';
    const log = c.var.log ?? baseLog;
    if (error instanceof AppError) {
      log.warn('request failed', { code: error.code, status: error.status, message: error.message });
      return c.json(
        { error: { code: error.code, message: error.message, details: error.details ?? undefined, requestId } },
        error.status as 400 | 401 | 403 | 404 | 409 | 422 | 500 | 501 | 502,
      );
    }
    log.error('unhandled error', { error });
    return c.json(
      { error: { code: 'internal_error', message: 'Internal server error', requestId } },
      500,
    );
  });

  return app;
}
