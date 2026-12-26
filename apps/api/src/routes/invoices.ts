/**
 * Invoice routes — rent bills for tenants.
 *
 * GET  /mine          — tenant sees own invoices; admin sees all invoices
 * GET  /:id           — one invoice + its payments (owner tenant or admin)
 * POST /:id/payments  — admin records a manual payment (cash / cheque / e-Transfer)
 *
 * Every invoice includes `amount_paid` and `balance_due`, computed from
 * succeeded payments (never stored — see migration 004).
 */

import { Router } from 'express';
import { pool, withTransaction } from '../db.js';
import { notFound, unauthorized } from '../errors.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { recordPayment } from '../services/payments.js';
import { IdParamSchema, RecordManualPaymentSchema } from '../validation.js';

const router = Router();

router.use(requireAuth);

/**
 * Invoice columns shared by every query. `paid` is a LATERAL subquery so each
 * invoice's total is computed in the same statement (exact NUMERIC math).
 */
const INVOICE_SELECT = `
  SELECT i.id, i.amount, i.due_date, i.status, i.period_label,
         paid.total AS amount_paid,
         (i.amount - paid.total)::numeric(10,2) AS balance_due,
         l.unit_no, b.name AS building_name, l.tenant_id`;

const INVOICE_FROM = `
  FROM invoices i
  JOIN leases l ON l.id = i.lease_id
  JOIN buildings b ON b.id = l.building_id
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'succeeded'), 0)::numeric(10,2) AS total
    FROM payments p
    WHERE p.invoice_id = i.id
  ) paid`;

router.get('/mine', async (req, res) => {
  if (!req.user) throw unauthorized();

  // Admin dashboard: all invoices across tenants
  if (req.user.role === 'admin') {
    const { rows } = await pool.query(
      `${INVOICE_SELECT}, u.email AS tenant_email, u.first_name, u.last_name
       ${INVOICE_FROM}
       JOIN users u ON u.id = l.tenant_id
       ORDER BY i.due_date DESC`
    );
    res.json({ invoices: rows });
    return;
  }

  // Tenant dashboard: only their invoices
  const { rows } = await pool.query(
    `${INVOICE_SELECT}
     ${INVOICE_FROM}
     WHERE l.tenant_id = $1
     ORDER BY i.due_date DESC`,
    [req.user.id]
  );
  res.json({ invoices: rows });
});

router.get('/:id', async (req, res) => {
  if (!req.user) throw unauthorized();
  const { id } = IdParamSchema.parse(req.params);

  const { rows } = await pool.query(`${INVOICE_SELECT} ${INVOICE_FROM} WHERE i.id = $1`, [id]);
  const invoice = rows[0];

  // A tenant asking for someone else's invoice gets the same 404 as a missing
  // one, so they can't even learn that the id exists.
  if (!invoice || (req.user.role !== 'admin' && invoice.tenant_id !== req.user.id)) {
    throw notFound('Invoice not found');
  }

  const { rows: payments } = await pool.query(
    `SELECT p.id, p.amount, p.currency, p.method, p.status,
            p.provider_reference AS "providerReference",
            p.failure_reason AS "failureReason",
            p.created_at AS "createdAt", p.updated_at AS "updatedAt",
            first_event.note
       FROM payments p
       LEFT JOIN LATERAL (
         SELECT e.note FROM payment_events e
          WHERE e.payment_id = p.id
          ORDER BY e.created_at, e.id
          LIMIT 1
       ) first_event ON true
      WHERE p.invoice_id = $1
      ORDER BY p.created_at DESC`,
    [id]
  );

  res.json({ invoice, payments });
});

router.post('/:id/payments', requireAdmin, async (req, res) => {
  if (!req.user) throw unauthorized();
  const { id } = IdParamSchema.parse(req.params);
  const { amount, note } = RecordManualPaymentSchema.parse(req.body);
  const adminId = req.user.id;

  // All money rules (locking, overpayment, cancelled/paid invoices, marking
  // the invoice paid) live in the payments service.
  const result = await withTransaction((client) =>
    recordPayment(client, {
      invoiceId: id,
      amount: amount.toFixed(2),
      method: 'manual',
      status: 'succeeded',
      recordedBy: adminId,
      source: 'admin',
      actorId: adminId,
      note,
      log: req.log,
    })
  );

  res.status(201).json({ payment: result.payment, invoice: result.invoice });
});

export default router;
