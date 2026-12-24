/**
 * Structured logger (pino).
 *
 * - Production: one JSON object per line — searchable/filterable in Render
 *   logs today and CloudWatch Logs Insights later.
 * - Development: human-readable, colorized output via pino-pretty.
 *
 * Secrets are redacted before anything is written.
 */

import pino from 'pino';
import { env, isProduction } from './env.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      'password',
      'passwordHash',
      'password_hash',
      'token',
      '*.password',
      '*.passwordHash',
      '*.password_hash',
      '*.token',
    ],
    censor: '[redacted]',
  },
  // Pretty output is for humans at a terminal; log platforms want raw JSON.
  transport: isProduction
    ? undefined
    : {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
      },
});
