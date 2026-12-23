/**
 * Rate limiting (per client IP).
 *
 * - loginLimiter:    brute-force protection — only FAILED logins count, so
 *                    a real user (or demo visitor) logging in is never blocked.
 * - registerLimiter: stops scripted mass sign-ups.
 * - apiLimiter:      generous ceiling for the whole API.
 *
 * Counts are kept in memory, which is fine for a single API instance.
 * (Running several instances — e.g. on AWS behind a load balancer — would
 * need a shared store such as Redis so limits apply across instances.)
 *
 * Requires `app.set('trust proxy', …)` in index.ts so the real client IP is
 * used instead of the hosting platform's proxy IP.
 */

import { rateLimit, type Options } from 'express-rate-limit';
import { env } from '../env.js';
import { AppError } from '../errors.js';

const MINUTE = 60 * 1000;

const shared: Partial<Options> = {
  // Standard `RateLimit` / `RateLimit-Policy` response headers
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  // Route 429s through the central error handler → same JSON shape
  // ({ error, requestId }) and a logged reason like every other error.
  handler: (_req, _res, next, options) => {
    next(new AppError(options.statusCode, String(options.message)));
  },
  // Automated test runs shouldn't trip the limits
  skip: () => env.NODE_ENV === 'test',
};

export const loginLimiter = rateLimit({
  ...shared,
  windowMs: 15 * MINUTE,
  limit: 10,
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts. Please wait 15 minutes and try again.',
});

export const registerLimiter = rateLimit({
  ...shared,
  windowMs: 60 * MINUTE,
  limit: 10,
  message: 'Too many sign-up attempts. Please try again later.',
});

export const apiLimiter = rateLimit({
  ...shared,
  windowMs: 15 * MINUTE,
  limit: 600,
  message: 'Too many requests. Please slow down and try again shortly.',
});
