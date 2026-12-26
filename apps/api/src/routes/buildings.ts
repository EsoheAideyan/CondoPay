/**
 * Building routes.
 *
 * GET  /  — public list (id + name) for the registration dropdown
 * POST /  — admin adds a building
 *
 * Buildings are managed by admins; tenants pick one when registering
 * (registration no longer creates buildings — see migration 003).
 */

import { Router } from 'express';
import { pool } from '../db.js';
import { conflict } from '../errors.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { CreateBuildingSchema } from '../validation.js';

const router = Router();

// Public: people registering aren't logged in yet. Exposes names only —
// nothing about tenants or leases.
router.get('/', async (_req, res) => {
  const { rows } = await pool.query<{ id: string; name: string }>(
    `SELECT id, name FROM buildings ORDER BY lower(name)`
  );
  res.json({ buildings: rows });
});

router.post('/', requireAuth, requireAdmin, async (req, res) => {
  const { name } = CreateBuildingSchema.parse(req.body);

  try {
    const { rows } = await pool.query<{ id: string; name: string }>(
      `INSERT INTO buildings (name) VALUES ($1) RETURNING id, name`,
      [name]
    );
    req.log.info(
      { event: 'building.created', buildingId: rows[0].id, adminId: req.user?.id },
      'Building created'
    );
    res.status(201).json({ building: rows[0] });
  } catch (err) {
    // Unique index on lower(name) — the DB is the source of truth, so two
    // admins adding the same name at once can't both succeed.
    if ((err as { code?: string }).code === '23505') {
      throw conflict('A building with this name already exists');
    }
    throw err;
  }
});

export default router;
