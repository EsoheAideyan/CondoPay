/**
 * Centralized error handling.
 *
 * Route handlers `throw` (or reject) instead of writing error responses
 * themselves. Express 5 forwards async errors to `errorHandler`, so a
 * failure anywhere — including a dropped DB connection — produces a JSON
 * response instead of a hung request or a crashed process.
 *
 * Every error response has the same shape:
 *   { "error": "Human readable message", "details"?: [{ field, message }] }
 * `details` is only present for validation errors (one entry per problem).
 */

import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

/** An expected error with an HTTP status, safe to show to the client. */
export class AppError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string) => new AppError(400, message);
export const unauthorized = (message = 'Unauthorized') => new AppError(401, message);
export const forbidden = (message = 'Forbidden') => new AppError(403, message);
export const notFound = (message = 'Not found') => new AppError(404, message);
export const conflict = (message: string) => new AppError(409, message);

/** Postgres error codes that are the client's fault, not a server bug. */
const PG_CLIENT_ERRORS: Record<string, { status: number; message: string }> = {
  '22P02': { status: 400, message: 'Invalid identifier or value format' }, // e.g. "abc" as a UUID
  '22007': { status: 400, message: 'Invalid date format' },
  '23505': { status: 409, message: 'Resource already exists' }, // unique violation
};

/** Catch-all for unknown routes — must be registered after all routers. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(notFound(`Route ${req.method} ${req.path} not found`));
};

/** Must be registered last. Express identifies it by its 4 arguments. */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  // Response already partly sent — let Express close the connection.
  if (res.headersSent) {
    next(err);
    return;
  }

  let status = 500;
  let message = 'Internal server error';
  let details: { field: string; message: string }[] | undefined;

  if (err instanceof AppError) {
    ({ status, message } = err);
  } else if (err instanceof ZodError) {
    // Thrown by Schema.parse() in route handlers (see validation.ts)
    status = 400;
    message = err.issues[0]?.message ?? 'Invalid request';
    details = err.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));
  } else if (err?.type === 'entity.parse.failed') {
    // Thrown by express.json() on invalid JSON bodies
    status = 400;
    message = 'Malformed JSON body';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    message = 'Request body too large';
  } else if (typeof err?.code === 'string' && PG_CLIENT_ERRORS[err.code]) {
    ({ status, message } = PG_CLIENT_ERRORS[err.code]);
  }

  // Logging happens once, in the pino-http access log line for this request
  // (see index.ts). Here we just hand it the details:
  // - 5xx: the real error (stack, DB message) — server-side only, never sent
  //   to the client since stack traces / SQL can leak internals.
  // - 4xx: the short client-facing message, so the log says *why* it failed.
  if (status >= 500) {
    res.err = err instanceof Error ? err : new Error(String(err));
  } else {
    res.locals.errorMessage = message;
  }

  // requestId lets a user-reported failure be matched to its log line
  const requestId = String(req.id);
  res
    .status(status)
    .json(details ? { error: message, requestId, details } : { error: message, requestId });
};
