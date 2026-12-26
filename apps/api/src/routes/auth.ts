/**
 * Auth routes: register, login, and current user.
 *
 * POST /register — create tenant account + lease in a chosen building (status: pending)
 * POST /login    — verify password, return JWT
 * GET  /me       — return user from token (protected)
 */

import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { pool, withTransaction } from '../db.js';
import { env } from '../env.js';
import { badRequest, conflict, unauthorized } from '../errors.js';
import { mapUser } from '../mappers.js';
import { requireAuth } from '../middleware/auth.js';
import type { AuthUser, JwtPayload } from '../types.js';
import { LoginSchema, RegisterSchema } from '../validation.js';

const router = Router();

/** Create a signed JWT the client sends back on future requests. */
function signToken(user: AuthUser): string {
  const payload: JwtPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
  };

  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

// --- Register: tenant signup + building + lease in one transaction ---
router.post('/register', async (req, res) => {
  // Validates + cleans input (trimmed, lowercased email, numeric rent).
  // Throws ZodError → 400 via the central error handler.
  const {
    email,
    password,
    firstName,
    lastName,
    phone,
    buildingId,
    unitNo,
    monthlyRent,
    leaseStart,
    leaseEnd,
  } = RegisterSchema.parse(req.body);

  // bcrypt with cost factor 10 — balances security vs speed.
  // Hashed before the transaction so the DB connection isn't held during it.
  const passwordHash = await bcrypt.hash(password, 10);

  // Any throw inside rolls back the whole signup (user + lease).
  const user = await withTransaction(async (client) => {
    // Tenants choose from admin-managed buildings (GET /api/buildings).
    // FOR SHARE: the building can't be deleted mid-signup.
    const building = await client.query(
      'SELECT 1 FROM buildings WHERE id = $1 FOR SHARE',
      [buildingId]
    );
    if (building.rows.length === 0) {
      throw badRequest('Selected building does not exist');
    }

    const existing = await client.query(
      'SELECT 1 FROM users WHERE email = $1',
      [email]
    );
    if (existing.rows.length > 0) {
      throw conflict('Email already registered');
    }

    const userResult = await client.query(
      `INSERT INTO users (email, password_hash, role, status, first_name, last_name, phone)
       VALUES ($1, $2, 'tenant', 'pending', $3, $4, $5)
       RETURNING id, email, role, status, first_name, last_name, phone`,
      [email, passwordHash, firstName, lastName, phone]
    );
    const created = mapUser(userResult.rows[0]);

    await client.query(
      `INSERT INTO leases (tenant_id, building_id, unit_no, monthly_rent, lease_start, lease_end)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        created.id,
        buildingId,
        unitNo,
        monthlyRent,
        leaseStart,
        leaseEnd,
      ]
    );

    return created;
  });

  req.log.info({ event: 'tenant.registered', userId: user.id }, 'Tenant registered');
  res.status(201).json({ user, token: signToken(user) });
});

// --- Login: check email + password, return JWT ---
router.post('/login', async (req, res) => {
  const { email, password } = LoginSchema.parse(req.body);

  const { rows } = await pool.query(
    `SELECT id, email, password_hash, role, status, first_name, last_name, phone
     FROM users WHERE email = $1`,
    [email]
  );

  if (rows.length === 0) {
    // Same message for wrong email or wrong password (don't leak which failed)
    throw unauthorized('Invalid email or password');
  }

  const valid = await bcrypt.compare(password, rows[0].password_hash);
  if (!valid) {
    throw unauthorized('Invalid email or password');
  }

  const user = mapUser(rows[0]);
  res.json({ user, token: signToken(user) });
});

// --- Current user (requires Authorization: Bearer <token>) ---
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

export default router;
