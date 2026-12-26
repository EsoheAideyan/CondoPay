/**
 * Payments service — the single "front door" for money.
 *
 * Every payment (Stripe, PayPal, Interac, manual) is recorded and updated
 * through these two functions so the money rules live in one place:
 *
 *   recordPayment()        — save a new payment against an invoice
 *   updatePaymentStatus()  — move a payment pending→succeeded/failed, succeeded→refunded
 *
 * Both take a client that is ALREADY inside a transaction (use `withTransaction`
 * from db.ts). Both lock the invoice row with SELECT … FOR UPDATE first, so two
 * payments for the same invoice are processed one after the other, never at
 * the same time (prevents double-paying via a race).
 *
 * Money math is done in Postgres NUMERIC (exact decimals), never JS floats.
 * Amounts are returned as strings like "1499.00" (how `pg` returns NUMERIC).
 *
 * Balance rule (never stored, always computed):
 *   amountPaid = SUM(payments.amount WHERE status = 'succeeded')
 *   balanceDue = invoice.amount - amountPaid
 * For overpayment checks, pending payments are also "reserved" so in-flight
 * money can't push the total above the invoice amount.
 */

import type pg from 'pg';
import type { Logger } from 'pino';
import { logger as rootLogger } from '../logger.js';
import { AppError, badRequest, conflict, notFound } from '../errors.js';

export type PaymentMethod = 'stripe' | 'paypal' | 'interac' | 'manual';
export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';
export type PaymentEventSource = 'api' | 'webhook' | 'admin' | 'system';
export type InvoiceStatus = 'open' | 'paid' | 'overdue' | 'cancelled';

export interface PaymentRow {
  id: string;
  invoiceId: string;
  amount: string;
  currency: string;
  method: PaymentMethod;
  status: PaymentStatus;
  providerReference: string | null;
  failureReason: string | null;
  recordedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InvoiceBalance {
  id: string;
  amount: string;
  status: InvoiceStatus;
  amountPaid: string;
  balanceDue: string;
}

export interface PaymentResult {
  payment: PaymentRow;
  invoice: InvoiceBalance;
  /** false when nothing changed (duplicate receipt / repeated status update) */
  changed: boolean;
}

/** Which status changes are allowed. Anything not listed is refused. */
const ALLOWED_TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  pending: ['succeeded', 'failed'],
  succeeded: ['refunded'],
  failed: [],
  refunded: [],
};

const PAYMENT_COLUMNS = `
  id, invoice_id AS "invoiceId", amount, currency, method, status,
  provider_reference AS "providerReference", failure_reason AS "failureReason",
  recorded_by AS "recordedBy", created_at AS "createdAt", updated_at AS "updatedAt"`;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Lock the invoice row for the rest of the transaction. */
async function lockInvoice(client: pg.PoolClient, invoiceId: string) {
  const { rows } = await client.query<{ id: string; amount: string; status: InvoiceStatus }>(
    `SELECT id, amount, status FROM invoices WHERE id = $1 FOR UPDATE`,
    [invoiceId]
  );
  if (rows.length === 0) throw notFound('Invoice not found');
  return rows[0];
}

/**
 * Recompute the invoice's paid/balance from its payments and flip its status:
 *   balance <= 0 and not paid  → 'paid'
 *   balance  > 0 and 'paid'    → 'overdue' if past due date, else 'open' (e.g. after a refund)
 * Cancelled invoices are never changed here.
 */
async function syncInvoice(client: pg.PoolClient, invoiceId: string): Promise<InvoiceBalance> {
  const { rows } = await client.query<InvoiceBalance & { dueDatePassed: boolean }>(
    `SELECT i.id, i.amount, i.status,
            COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'succeeded'), 0)::numeric(10,2) AS "amountPaid",
            (i.amount - COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'succeeded'), 0))::numeric(10,2) AS "balanceDue",
            i.due_date < CURRENT_DATE AS "dueDatePassed"
       FROM invoices i
       LEFT JOIN payments p ON p.invoice_id = i.id
      WHERE i.id = $1
      GROUP BY i.id`,
    [invoiceId]
  );
  const { dueDatePassed, ...invoice } = rows[0];
  const balance = Number(invoice.balanceDue); // only used for a sign check, not math

  let nextStatus: InvoiceStatus | null = null;
  if (invoice.status !== 'cancelled') {
    if (balance <= 0 && invoice.status !== 'paid') nextStatus = 'paid';
    else if (balance > 0 && invoice.status === 'paid') nextStatus = dueDatePassed ? 'overdue' : 'open';
  }

  if (nextStatus) {
    await client.query(`UPDATE invoices SET status = $2 WHERE id = $1`, [invoiceId, nextStatus]);
    invoice.status = nextStatus;
  }
  return invoice;
}

async function insertEvent(
  client: pg.PoolClient,
  e: {
    paymentId: string;
    from: PaymentStatus | null;
    to: PaymentStatus;
    source: PaymentEventSource;
    actorId?: string | null;
    note?: string | null;
  }
) {
  await client.query(
    `INSERT INTO payment_events (payment_id, from_status, to_status, source, actor_id, note)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [e.paymentId, e.from, e.to, e.source, e.actorId ?? null, e.note ?? null]
  );
}

// ---------------------------------------------------------------------------
// recordPayment
// ---------------------------------------------------------------------------

export interface RecordPaymentInput {
  invoiceId: string;
  /** e.g. "400.00" or 400 — at most 2 decimal places, must be > 0 */
  amount: string | number;
  method: PaymentMethod;
  /** New payments start as 'pending' (card in progress) or 'succeeded' (manual / confirmed). */
  status: Extract<PaymentStatus, 'pending' | 'succeeded'>;
  providerReference?: string | null;
  /** Admin who entered a manual/Interac payment */
  recordedBy?: string | null;
  source: PaymentEventSource;
  actorId?: string | null;
  note?: string | null;
  log?: Logger;
}

export async function recordPayment(
  client: pg.PoolClient,
  input: RecordPaymentInput
): Promise<PaymentResult> {
  const log = input.log ?? rootLogger;
  const providerReference = input.providerReference?.trim() || null;
  const amount = String(input.amount).trim();

  // 1. Lock the invoice so concurrent payments for it run one at a time.
  const invoice = await lockInvoice(client, input.invoiceId);

  // 2. Duplicate receipt (e.g. a webhook delivered twice) → return the existing payment.
  if (providerReference) {
    const { rows } = await client.query<PaymentRow>(
      `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE method = $1 AND provider_reference = $2`,
      [input.method, providerReference]
    );
    if (rows.length > 0) {
      const existing = rows[0];
      if (existing.invoiceId !== input.invoiceId) {
        throw conflict('This payment reference is already recorded against a different invoice');
      }
      log.info(
        { event: 'payment.duplicate_ignored', paymentId: existing.id, invoiceId: input.invoiceId },
        'Duplicate payment reference — returning existing payment'
      );
      return { payment: existing, invoice: await syncInvoice(client, input.invoiceId), changed: false };
    }
  }

  // 3. Invoice must be payable.
  if (invoice.status === 'cancelled') throw conflict('This invoice has been cancelled and cannot be paid');
  if (invoice.status === 'paid') throw conflict('This invoice is already paid in full');

  // 4. Validate the amount and check it against what's left (pending counts as reserved).
  //    Done in SQL NUMERIC so there are no floating-point rounding errors.
  const { rows: check } = await client.query<{
    positive: boolean;
    twoDecimals: boolean;
    remaining: string;
    exceeds: boolean;
  }>(
    `WITH amt AS (SELECT $2::numeric AS v),
          reserved AS (
            SELECT COALESCE(SUM(amount), 0) AS total
              FROM payments
             WHERE invoice_id = $1 AND status IN ('succeeded', 'pending')
          )
     SELECT amt.v > 0 AS positive,
            amt.v = round(amt.v, 2) AS "twoDecimals",
            ($3::numeric - reserved.total)::numeric(10,2) AS remaining,
            amt.v > ($3::numeric - reserved.total) AS exceeds
       FROM amt, reserved`,
    [input.invoiceId, amount, invoice.amount]
  ).catch((err: { code?: string }) => {
    if (err.code === '22P02') throw badRequest('Amount must be a number'); // not numeric text
    throw err;
  });
  const c = check[0];
  if (!c.positive) throw badRequest('Amount must be greater than 0');
  if (!c.twoDecimals) throw badRequest('Amount can have at most 2 decimal places');
  if (c.exceeds) throw badRequest(`Amount exceeds balance due ($${c.remaining})`);

  // 5. Save the payment + its first history entry.
  const { rows: inserted } = await client.query<PaymentRow>(
    `INSERT INTO payments (invoice_id, amount, method, status, provider_reference, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${PAYMENT_COLUMNS}`,
    [input.invoiceId, amount, input.method, input.status, providerReference, input.recordedBy ?? null]
  );
  const payment = inserted[0];
  await insertEvent(client, {
    paymentId: payment.id,
    from: null,
    to: payment.status,
    source: input.source,
    actorId: input.actorId,
    note: input.note,
  });

  // 6. Flip the invoice to 'paid' if the balance reached 0.
  const updated = await syncInvoice(client, input.invoiceId);

  // 7. Business event logs.
  log.info(
    {
      event: 'payment.recorded',
      paymentId: payment.id,
      invoiceId: input.invoiceId,
      amount: payment.amount,
      method: payment.method,
      status: payment.status,
      source: input.source,
      actorId: input.actorId ?? null,
      balanceDue: updated.balanceDue,
    },
    'Payment recorded'
  );
  // (invoice was not 'paid' before — step 3 refuses that — so this is a real change)
  if (updated.status === 'paid') {
    log.info({ event: 'invoice.paid', invoiceId: input.invoiceId }, 'Invoice paid in full');
  }

  return { payment, invoice: updated, changed: true };
}

// ---------------------------------------------------------------------------
// updatePaymentStatus
// ---------------------------------------------------------------------------

export interface UpdatePaymentStatusInput {
  paymentId: string;
  toStatus: PaymentStatus;
  source: PaymentEventSource;
  actorId?: string | null;
  failureReason?: string | null;
  note?: string | null;
  log?: Logger;
}

export async function updatePaymentStatus(
  client: pg.PoolClient,
  input: UpdatePaymentStatusInput
): Promise<PaymentResult> {
  const log = input.log ?? rootLogger;

  // Find the invoice first, then lock it BEFORE the payment — same lock order as
  // recordPayment(), so the two can never deadlock each other.
  const { rows: found } = await client.query<{ invoiceId: string }>(
    `SELECT invoice_id AS "invoiceId" FROM payments WHERE id = $1`,
    [input.paymentId]
  );
  if (found.length === 0) throw notFound('Payment not found');
  const { invoiceId } = found[0];

  const invoice = await lockInvoice(client, invoiceId);
  const { rows: locked } = await client.query<PaymentRow>(
    `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = $1 FOR UPDATE`,
    [input.paymentId]
  );
  const current = locked[0];

  // Same status again (e.g. repeated webhook) → nothing to do.
  if (current.status === input.toStatus) {
    return { payment: current, invoice: await syncInvoice(client, invoiceId), changed: false };
  }

  if (!ALLOWED_TRANSITIONS[current.status].includes(input.toStatus)) {
    throw new AppError(409, `Cannot change a ${current.status} payment to ${input.toStatus}`);
  }

  const { rows: updatedRows } = await client.query<PaymentRow>(
    `UPDATE payments
        SET status = $2::payment_status,
            failure_reason = CASE WHEN $2::payment_status = 'failed' THEN $3::text ELSE failure_reason END,
            updated_at = NOW()
      WHERE id = $1
      RETURNING ${PAYMENT_COLUMNS}`,
    [input.paymentId, input.toStatus, input.failureReason ?? null]
  );
  const payment = updatedRows[0];
  await insertEvent(client, {
    paymentId: payment.id,
    from: current.status,
    to: payment.status,
    source: input.source,
    actorId: input.actorId,
    note: input.note ?? input.failureReason,
  });

  const updated = await syncInvoice(client, invoiceId);

  log.info(
    {
      event: 'payment.status_changed',
      paymentId: payment.id,
      invoiceId,
      from: current.status,
      to: payment.status,
      source: input.source,
      actorId: input.actorId ?? null,
      balanceDue: updated.balanceDue,
    },
    'Payment status changed'
  );
  if (invoice.status === 'cancelled' && payment.status === 'succeeded') {
    // Money arrived for a cancelled invoice — needs a human (refund or reinstate).
    log.warn({ event: 'payment.on_cancelled_invoice', paymentId: payment.id, invoiceId }, 'Payment succeeded on a cancelled invoice');
  }
  if (updated.status !== invoice.status) {
    log.info(
      { event: updated.status === 'paid' ? 'invoice.paid' : 'invoice.reopened', invoiceId, from: invoice.status, to: updated.status },
      updated.status === 'paid' ? 'Invoice paid in full' : 'Invoice reopened'
    );
  }

  return { payment, invoice: updated, changed: true };
}
