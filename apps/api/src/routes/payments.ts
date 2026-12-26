/**
 * Payment routes.
 *
 * GET /mine — tenant sees their own payments; admin sees all payments.
 *             (Data source for the transaction-history screen.)
 */

import { Router } from 'express';
import { pool } from '../db.js';
import { unauthorized } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

router.use(requireAuth);

router.get('/mine', async (req, res) => {
  if (!req.user) throw unauthorized();
  const isAdmin = req.user.role === 'admin';

  const { rows } = await pool.query(
    `SELECT p.id, p.invoice_id AS "invoiceId", p.amount, p.currency, p.method, p.status,
            p.provider_reference AS "providerReference",
            p.failure_reason AS "failureReason",
            p.created_at AS "createdAt",
            i.period_label AS "periodLabel",
            l.unit_no AS "unitNo", b.name AS "buildingName"
            ${isAdmin ? `, u.email AS "tenantEmail", u.first_name AS "tenantFirstName", u.last_name AS "tenantLastName"` : ''}
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       JOIN leases l ON l.id = i.lease_id
       JOIN buildings b ON b.id = l.building_id
       ${isAdmin ? 'JOIN users u ON u.id = l.tenant_id' : ''}
      ${isAdmin ? '' : 'WHERE l.tenant_id = $1'}
      ORDER BY p.created_at DESC
      LIMIT 500`,
    isAdmin ? [] : [req.user.id]
  );

  res.json({ payments: rows });
});

export default router;
