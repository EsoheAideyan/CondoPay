/**
 * CondoPay API entry point.
 *
 * Sets up security + logging middleware, health check, route modules,
 * centralized error handling, and graceful shutdown.
 * Run with: npm run dev
 */

import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { pool } from './db.js';
import { env } from './env.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { logger } from './logger.js';
import { apiLimiter, loginLimiter, registerLimiter } from './middleware/rateLimit.js';
import authRoutes from './routes/auth.js';
import buildingRoutes from './routes/buildings.js';
import tenantRoutes from './routes/tenants.js';
import invoiceRoutes from './routes/invoices.js';
import paymentRoutes from './routes/payments.js';
import maintenanceRoutes from './routes/maintenance.js';

const app = express();

// Render (and most hosts / AWS load balancers) put one proxy in front of the
// app. Trusting exactly one hop makes req.ip the real client IP — needed for
// per-client rate limits — without letting clients spoof X-Forwarded-For.
app.set('trust proxy', 1);

/** Full request path, even after Express routers have rewritten req.url. */
const fullUrl = (req: { url?: string; originalUrl?: string }) =>
  req.originalUrl ?? req.url;

/** Accept a caller-supplied request id only if it's short and safe to log. */
const SAFE_REQUEST_ID = /^[\w-]{1,64}$/;

// Request id + access log. Registered first so every later middleware,
// route, and the error handler can use req.id / req.log.
app.use(
  pinoHttp({
    logger,
    genReqId(req, res) {
      const incoming = req.headers['x-request-id'];
      const id =
        typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming)
          ? incoming
          : randomUUID();
      // Returned to the client so a failure can be matched to its log line
      res.setHeader('X-Request-Id', id);
      return id;
    },
    // 2xx/3xx → info, 4xx → warn, 5xx → error
    customLogLevel(_req, res, err) {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    // Readable one-line summary, e.g. "POST /api/auth/login 401".
    // originalUrl, because Express rewrites req.url inside routers ("/login").
    customSuccessMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
    customErrorMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
    // 4xx: include the client-facing reason set by errorHandler (errors.ts)
    customSuccessObject: (_req, res, val) =>
      res.locals?.errorMessage ? { ...val, errorMessage: res.locals.errorMessage } : val,
    // Render polls /health constantly — it would drown out real traffic
    autoLogging: { ignore: (req) => req.url === '/health' },
    // Compact entries: no headers or bodies (keeps personal data out of logs)
    serializers: {
      req: (req) => ({ id: req.id, method: req.method, url: req.url }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  })
);

// Security headers (nosniff, HSTS, frame protection, …). This API only
// serves JSON, so helmet's defaults apply cleanly.
app.use(helmet());

// Exact origins (production site + local dev). CORS_ORIGINS is comma-separated.
const corsOrigins = new Set(
  [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    env.CORS_ORIGIN,
    ...(env.CORS_ORIGINS?.split(',') ?? []),
  ]
    .flatMap((o) => (o ? [o.trim()] : []))
    .filter(Boolean)
);

// Optional pattern for Vercel preview URLs (validated at startup in env.ts)
const corsOriginPattern = env.CORS_ORIGIN_PATTERN
  ? new RegExp(env.CORS_ORIGIN_PATTERN)
  : undefined;


app.use(
  cors({
    origin(origin, callback) {
      // No Origin header = not a browser cross-site request (curl, health checks)
      if (!origin || corsOrigins.has(origin) || corsOriginPattern?.test(origin)) {
        callback(null, true);
        return;
      }
      // Helps troubleshoot "Cannot reach the API" reports from a new URL
      logger.warn({ origin }, 'CORS: origin not allowed');
      callback(null, false);
    },
    // Let browser JS read the request id from cross-origin responses
    exposedHeaders: ['X-Request-Id'],
  })
);

// Rate limits run before body parsing so rejected requests cost almost nothing.
// /health is outside /api, so platform health checks are never limited.
app.use('/api', apiLimiter);
app.use('/api/auth/login', loginLimiter);
app.use('/api/auth/register', registerLimiter);

// Parse JSON request bodies (e.g. { email, password } on login).
// 100kb is Express's default — stated explicitly as a deliberate limit;
// larger bodies get a 413 from the error handler.
app.use(express.json({ limit: '100kb' }));

// Public health check — used by you now, by deploy platforms later
app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'degraded', database: 'disconnected' });
  }
});

// Auth: /api/auth/register, /api/auth/login, /api/auth/me
app.use('/api/auth', authRoutes);

// Buildings: GET /api/buildings (public list), POST /api/buildings (admin)
app.use('/api/buildings', buildingRoutes);

// Admin: /api/tenants, /api/tenants/:id/status
app.use('/api/tenants', tenantRoutes);

// Invoices: GET /mine, GET /:id, POST /:id/payments (admin)
app.use('/api/invoices', invoiceRoutes);

// Payments: GET /api/payments/mine
app.use('/api/payments', paymentRoutes);

// Maintenance: /api/maintenance/mine, POST /, PATCH /:id/status
app.use('/api/maintenance', maintenanceRoutes);

// Unknown routes → JSON 404 (instead of Express's default HTML page)
app.use(notFoundHandler);

// Must be last: turns every thrown/rejected error into a JSON response
app.use(errorHandler);

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'CondoPay API listening');
});

// --- Graceful shutdown ---
// Render sends SIGTERM on every deploy/restart (as do Docker, ECS, etc.).
// Stop accepting new connections, let in-flight requests finish, then close
// the DB pool — so no request is cut off mid-transaction.
const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutdown started: draining connections');

  // Safety net: don't hang forever on a stuck connection
  setTimeout(() => {
    logger.error('Shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  server.close((err) => {
    pool
      .end()
      .catch((poolErr) => logger.error({ err: poolErr }, 'Error closing DB pool'))
      .finally(() => {
        logger.info('Shutdown complete');
        process.exit(err ? 1 : 0);
      });
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Last line of defence: record the cause before the process dies, so a
// crash is visible in the logs. Exiting lets the platform restart a clean
// process rather than continuing in an unknown state.
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception, exiting');
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection, exiting');
  process.exit(1);
});
