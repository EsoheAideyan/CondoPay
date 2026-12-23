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

**Core flows:** register tenant → pending status → admin approves → first rent invoice is created → tenant/admin view invoices. Active tenants can also submit maintenance requests, and admins can track them through resolution.

**UX:** light/dark mode, persistent zoom controls with inline guidance, accessible form feedback, password visibility and strength checks, sortable/paginated invoices, and tenant search.

**Deployment:** Vercel frontend + Render API/PostgreSQL.

**Not in Tier 1 yet:** real payment processing, email notifications, Prisma, or TanStack Query.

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

The API validates its environment at startup and exits with a clear message if something is wrong — e.g. `DATABASE_URL` must be a `postgres://` URL and `JWT_SECRET` must be at least 32 characters. Optional: `LOG_LEVEL` (`info` by default; `debug`, `warn`, …).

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
| POST | `/api/auth/register` | — | Tenant signup + lease (strong password required) |
| POST | `/api/auth/login` | — | Login → JWT |
| GET | `/api/auth/me` | Bearer | Current user |
| GET | `/api/tenants` | Admin | List tenants |
| PATCH | `/api/tenants/:id/status` | Admin | Approve / deactivate; approval creates first invoice |
| GET | `/api/invoices/mine` | User | Tenant: own invoices; Admin: all |
| GET | `/api/maintenance/mine` | User | Maintenance requests |
| POST | `/api/maintenance` | Active tenant | Submit maintenance request |
| PATCH | `/api/maintenance/:id/status` | Admin | Update maintenance status |

## Reliability & security

**Error responses** all share one shape:

```json
{ "error": "Human-readable message", "requestId": "3f9a1c2e-…", "details": [{ "field": "email", "message": "…" }] }
```

`details` appears only for validation errors. Unexpected server errors never expose stack traces or SQL; the web app shows them as e.g. *"Internal server error (ref: 3f9a1c2e)"*.

**Tracing a failure:** every response carries an `X-Request-Id` header. The same id is in the error body and on the server's log line for that request, so a user-reported reference leads straight to the cause in the logs.

**Logging:** one structured JSON line per request in production (readable, colorized output locally). Key business events are logged too — `tenant.registered`, `tenant.status_changed`, `maintenance.created`, `maintenance.status_changed`. Authorization headers, cookies, passwords, and tokens are redacted; request bodies are never logged.

**Validation:** every request body and `:id` parameter is validated with Zod before reaching the database — e.g. rent must be a positive amount with at most 2 decimals, lease end must follow lease start, ids must be UUIDs.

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

- Stripe Checkout + webhook-driven payment status
- Email notifications for approvals, invoices, and maintenance updates
- Automated tests and CI
- httpOnly cookie sessions
- Prisma and TanStack Query (optional refactors)
- AWS / Redis (only when scale requires them)
