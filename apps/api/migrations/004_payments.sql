-- Payments ("receipt book") and payment_events (audit trail).
--
-- Design notes:
--   * An invoice's balance is NEVER stored. It is always computed as
--       invoice.amount - SUM(payments.amount WHERE status = 'succeeded')
--     so it can't drift out of sync with the payments behind it.
--   * payments has no tenant_id: the tenant is found via invoice -> lease -> tenant,
--     so there is only one source of truth for "who owes this".
--   * Rules that need to look at other rows (no overpayment, no paying a
--     cancelled invoice) are enforced in the API's recordPayment() service,
--     which locks the invoice row with FOR UPDATE.

CREATE TYPE payment_method AS ENUM ('stripe', 'paypal', 'interac', 'manual');
CREATE TYPE payment_status AS ENUM ('pending', 'succeeded', 'failed', 'refunded');
CREATE TYPE payment_event_source AS ENUM ('api', 'webhook', 'admin', 'system');

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- RESTRICT: an invoice that has payments can't be deleted (money history must not vanish)
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  amount NUMERIC(10, 2) NOT NULL CONSTRAINT payments_amount_positive CHECK (amount > 0),
  currency CHAR(3) NOT NULL DEFAULT 'CAD' CONSTRAINT payments_currency_cad CHECK (currency = 'CAD'),
  method payment_method NOT NULL,
  status payment_status NOT NULL DEFAULT 'pending',
  -- Stripe PaymentIntent id, PayPal order id, Interac reference number, etc.
  provider_reference TEXT CONSTRAINT payments_provider_reference_not_blank
    CHECK (provider_reference IS NULL OR btrim(provider_reference) <> ''),
  failure_reason TEXT,
  -- Admin who entered a manual/Interac payment; kept even if that admin is deleted
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Idempotency: the same provider receipt can only be recorded once per method,
-- so a duplicated webhook can't count a payment twice.
CREATE UNIQUE INDEX payments_method_provider_ref_unique
  ON payments (method, provider_reference)
  WHERE provider_reference IS NOT NULL;

CREATE INDEX idx_payments_invoice_id ON payments(invoice_id);
CREATE INDEX idx_payments_status ON payments(status);
CREATE INDEX idx_payments_created_at ON payments(created_at DESC);

-- Append-only history of every payment status change.
CREATE TABLE payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  from_status payment_status,            -- NULL when the payment is first created
  to_status payment_status NOT NULL,
  source payment_event_source NOT NULL,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_events_status_changes
    CHECK (from_status IS NULL OR from_status <> to_status)
);

CREATE INDEX idx_payment_events_payment_id ON payment_events(payment_id, created_at);
