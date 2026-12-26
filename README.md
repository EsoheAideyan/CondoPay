# CondoPay v2 (Tier 1)

Digital rent management platform — **React + Express + PostgreSQL + JWT**.

The previous Firebase MVP lives in [`legacy/`](legacy/) for reference only.

## What Tier 1 includes

| Layer | Tech |
|-------|------|
| Frontend | React 19, TypeScript, Vite, Tailwind, React Router |
| Backend | Node, Express 5, TypeScript, Zod validation |
| Database | PostgreSQL (Docker locally) |
| Auth | JWT (Bearer token in `localStorage`), bcrypt password hashing |
| Observability | pino structured JSON logs, per-request IDs |
| Security | helmet headers, rate limiting, startup env validation |
| Shared code | `@condopay/shared` workspace package (password rules used by web + API) |

**Core flows:** admin adds buildings → tenant registers and picks their building → pending status → admin approves → first rent invoice is created → tenant/admin view invoices with amount paid and balance due → admin records payments (partial payments allowed; the invoice flips to paid at $0). Active tenants can also submit maintenance requests, and admins can track them through resolution.

**UX:** light/dark mode, persistent zoom controls with inline guidance, accessible form feedback, password visibility and strength checks, sortable/paginated invoices with Paid/Balance columns, an admin "Record payment" dialog, and tenant search.

**Deployment:** Vercel frontend + Render API/PostgreSQL.

**Not yet:** online card/PayPal processing (the payments ledger is in place — Stripe is next), email notifications, Prisma, or TanStack Query.

**Deploy:** See [`DEPLOY.md`](DEPLOY.md) — Vercel (web) + Render (API + DB).

## Project layout

```text
condopay/
  apps/
    web/          # React UI (port 5173)
    api/          # REST API (port 4000)
  packages/
    shared/       # @condopay/shared — code used by both apps (password rules)
  legacy/         # Old Firebase app (archived)
  docker-compose.yml
  package.json    # npm workspaces
```

## Quick start

### 1. Prerequisites

- Node.js 20+
- Docker Desktop (for Postgres)

### 2. Install

```bash
npm install
```

### 3. Environment

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
```

Edit `apps/api/.env` if needed (defaults match `docker-compose.yml`).

The API validates its environment at startup and exits with a clear message if something is wrong — e.g. `DATABASE_URL` must be a `postgres://` URL and `JWT_SECRET` must be at least 32 characters. Optional: `LOG_LEVEL` (`info` by default; `debug`, `warn`, …) and `CORS_ORIGIN_PATTERN` (a `^…$` regex for extra allowed origins such as Vercel preview URLs — see [`DEPLOY.md`](DEPLOY.md)).

### 4. Database

```bash
npm run db:up
npm run db:migrate
npm run db:seed
```

### 5. Run

Start each app in a separate terminal:

```bash
npm run dev:api
npm run dev:web
```

- Web: http://localhost:5173
- API health check: http://localhost:4000/health

`dev` and `build` automatically compile `packages/shared` first (via `predev` / `prebuild` scripts), so no extra step is needed.

### Demo logins (after seed)

| Role | Email | Password |
|------|-------|----------|
| Admin | `admin@demo.condopay.com` | `Demo123!` |
| Tenant | `tenant@demo.condopay.com` | `Demo123!` |

## API endpoints (Tier 1)

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/health` | — | Health + DB check |
| POST | `/api/auth/register` | — | Tenant signup + lease in a chosen building (`buildingId`; strong password required) |
| POST | `/api/auth/login` | — | Login → JWT |
| GET | `/api/auth/me` | Bearer | Current user |
| GET | `/api/buildings` | — | List buildings (for the registration dropdown) |
| POST | `/api/buildings` | Admin | Add a building (names are unique, case-insensitive) |
| GET | `/api/tenants` | Admin | List tenants |
| PATCH | `/api/tenants/:id/status` | Admin | Approve / deactivate; approval creates first invoice |
| GET | `/api/invoices/mine` | User | Tenant: own invoices; Admin: all — each with `amount_paid` and `balance_due` |
| GET | `/api/invoices/:id` | User | One invoice + its payments (tenants: own invoices only) |
| POST | `/api/invoices/:id/payments` | Admin | Record a manual payment (cash / cheque / e-Transfer) |
| GET | `/api/payments/mine` | User | Tenant: own payments; Admin: all |
| GET | `/api/maintenance/mine` | User | Maintenance requests |
| POST | `/api/maintenance` | Active tenant | Submit maintenance request |
| PATCH | `/api/maintenance/:id/status` | Admin | Update maintenance status |

## Payments

Every payment — manual today, Stripe / PayPal / Interac next — goes through one service ([`apps/api/src/services/payments.ts`](apps/api/src/services/payments.ts)) so the money rules live in one place:

- **Ledger, not a flag:** each payment is a row in `payments` (amount, CAD, method, status, provider reference); every status change is appended to `payment_events` as an audit trail.
- **Balance is computed, never stored:** `balance_due = invoice amount − sum of succeeded payments`, so it can't drift out of sync. Money math is done in Postgres `NUMERIC`, never JavaScript floats.
- **Partial payments** are allowed; **overpayment** is refused (in-flight `pending` payments count as reserved). Cancelled or already-paid invoices can't be paid.
- **Race-safe:** the invoice row is locked (`SELECT … FOR UPDATE`) while a payment is recorded, so two simultaneous payments can't both succeed.
- **Idempotent:** the same provider reference (e.g. a webhook delivered twice) is recorded only once — enforced by the service and a unique index.
- **Allowed status changes:** `pending → succeeded | failed`, `succeeded → refunded`. A refund reopens the invoice (`open`, or `overdue` if past due).
- **Database guards:** amount > 0, CAD only, and invoices/payments with history can't be deleted.

**Migrations** run automatically when the API starts on Render (already-applied files are skipped). `004_payments.sql` creates the ledger; `005_backfill_paid_invoices.sql` reconciles invoices that were marked paid before payment tracking existed by recording a clearly labelled backfill payment for each.

## Reliability & security

**Error responses** all share one shape:

```json
{ "error": "Human-readable message", "requestId": "3f9a1c2e-…", "details": [{ "field": "email", "message": "…" }] }
```

`details` appears only for validation errors. Unexpected server errors never expose stack traces or SQL; the web app shows them as e.g. *"Internal server error (ref: 3f9a1c2e)"*.

**Tracing a failure:** every response carries an `X-Request-Id` header. The same id is in the error body and on the server's log line for that request, so a user-reported reference leads straight to the cause in the logs.

**Logging:** one structured JSON line per request in production (readable, colorized output locally). Key business events are logged too — `tenant.registered`, `tenant.status_changed`, `building.created`, `payment.recorded`, `payment.status_changed`, `invoice.paid`, `invoice.reopened`, `maintenance.created`, `maintenance.status_changed`. Authorization headers, cookies, passwords, and tokens are redacted; request bodies are never logged.

**Validation:** every request body and `:id` parameter is validated with Zod before reaching the database — e.g. rent and payment amounts must be positive with at most 2 decimals, lease end must follow lease start, ids must be UUIDs.

**Rate limits (per client IP):**

| Endpoint | Limit |
|----------|-------|
| `POST /api/auth/login` | 10 **failed** attempts / 15 min (successful logins don't count) |
| `POST /api/auth/register` | 10 / hour |
| All `/api/*` | 600 / 15 min |

Exceeding a limit returns `429` with a `Retry-After` header.

**Other hardening:** helmet security headers, 100kb request body limit, transactions for multi-step writes, and graceful shutdown (on `SIGTERM`, in-flight requests finish before the database pool closes).

## Deploy to production

See **[DEPLOY.md](DEPLOY.md)** for step-by-step Vercel + Render setup.

## What we removed / archived

| Before | Now |
|--------|-----|
| `frontend/` (CRA + Firebase) | `legacy/frontend-firebase/` |
| `backend/` (empty Express manifest) | `legacy/backend-stub/` |

You can delete `legacy/` when you no longer need the old UI as reference.

## Next (Tier 2+)

- Stripe Checkout + webhook-driven payment status (uses the payments service above)
- Transaction history screen, PayPal sandbox, Interac e-Transfer reconciliation
- Email notifications for approvals, invoices, and maintenance updates
- Automated tests and CI
- httpOnly cookie sessions
- Prisma and TanStack Query (optional refactors)
- AWS / Redis (only when scale requires them)
