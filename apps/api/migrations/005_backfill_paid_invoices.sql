-- Backfill payments for invoices that were marked 'paid' before payment
-- tracking existed (migration 004).
--
-- Problem: those invoices have status = 'paid' but no payment rows, so the
-- computed balance (amount - succeeded payments) shows the full amount owing —
-- a contradiction ("Paid" with a $1,500 balance).
--
-- Fix: for every 'paid' invoice whose succeeded payments don't cover the full
-- amount, record one payment for the missing part. Each is clearly labelled
-- (source 'system' + a "Backfill" note in payment_events) so the audit trail
-- shows these are reconciliation entries, not real transactions.
--
-- Safe to run on any database: invoices already fully covered are skipped,
-- and the migration runner only ever applies this file once.

WITH gaps AS (
  SELECT i.id AS invoice_id,
         i.amount - COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'succeeded'), 0) AS missing
    FROM invoices i
    LEFT JOIN payments p ON p.invoice_id = i.id
   WHERE i.status = 'paid'
   GROUP BY i.id, i.amount
),
inserted AS (
  INSERT INTO payments (invoice_id, amount, method, status)
  SELECT invoice_id, missing, 'manual', 'succeeded'
    FROM gaps
   WHERE missing > 0
  RETURNING id
)
INSERT INTO payment_events (payment_id, from_status, to_status, source, note)
SELECT id, NULL, 'succeeded', 'system',
       'Backfill: invoice was marked paid before payment tracking existed'
  FROM inserted;
