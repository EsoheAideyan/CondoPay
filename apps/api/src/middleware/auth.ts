/**
 * Authentication middleware.
 *
 * Protects routes by requiring a valid JWT in the Authorization header.
 * After verification, attaches the full user record to req.user.
 */

import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../db.js';
import { env } from '../env.js';
import { forbidden, unauthorized } from '../errors.js';
import { mapUser } from '../mappers.js';
import type { JwtPayload } from '../types.js';

/**
 * Require a valid Bearer token. Use on any route that needs a logged-in user.
 *
 * Flow: read header → verify JWT → load fresh user from DB → call next().
 * We reload from DB so role/status changes take effect without re-login.
 */
export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw unauthorized('Missing or invalid authorization header');
  }

  const token = header.slice(7); // Strip "Bearer " prefix

  // Only JWT problems are auth failures. DB errors below are NOT caught here,
  // so an outage surfaces as a 500 instead of being disguised as a bad token.
  let payload: JwtPayload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET) as JwtPayload;
  } catch {
    throw unauthorized('Invalid or expired token');
  }

  const { rows } = await pool.query(
    `SELECT id, email, role, status, first_name, last_name, phone
     FROM users WHERE id = $1`,
    [payload.sub]
  );

  if (rows.length === 0) {
    throw unauthorized('User not found');
  }

  req.user = mapUser(rows[0]);
  next();
}

/** Require admin role — chain after requireAuth on admin-only routes. */
export function requireAdmin(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) throw unauthorized();
  if (req.user.role !== 'admin') throw forbidden('Admin access required');
  next();
}
