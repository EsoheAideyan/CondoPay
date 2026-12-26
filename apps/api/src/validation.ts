/**
 * Request validation schemas (Zod).
 *
 * Handlers call `Schema.parse(req.body)` and get back typed, cleaned data
 * (trimmed strings, lowercased email, numeric rent). Invalid input throws a
 * ZodError, which the central error handler turns into a 400 response.
 *
 * Messages that existed before Zod are kept word-for-word so client-facing
 * behavior doesn't change; new messages only cover checks that didn't exist.
 */

import { getPasswordErrors, PASSWORD_MAX_LENGTH } from '@condopay/shared';
import { z } from 'zod';

// ---------- Reusable building blocks ----------

/**
 * Error-message picker for type errors: absent values (undefined/null) get
 * the "missing" message; present-but-wrong-type values (e.g. 123 where text
 * is expected) get a specific one, so the client knows what to fix.
 */
const missingOr =
  (missingMessage: string, wrongTypeMessage: string) =>
  (issue: { input?: unknown }) =>
    issue.input === undefined || issue.input === null
      ? missingMessage
      : wrongTypeMessage;

/** Request body must be a JSON object (not missing, an array, a string…). */
const body = <T extends z.ZodRawShape>(shape: T, missingMessage: string) =>
  z.object(shape, {
    error: missingOr(missingMessage, 'Request body must be a JSON object'),
  });

/**
 * Required text field: must be a string, trimmed, non-empty, length-capped.
 * Absent or blank → `missingMessage`; non-string → "<label> must be text".
 */
const requiredText = (label: string, max: number, missingMessage: string) =>
  z
    .string({ error: missingOr(missingMessage, `${label} must be text`) })
    .trim()
    .min(1, missingMessage)
    .max(max, `${label} must be at most ${max} characters`);

const email = (missingMessage: string) =>
  z
    .string({ error: missingOr(missingMessage, 'Email must be text') })
    .trim()
    .toLowerCase()
    .min(1, missingMessage)
    .max(254, 'Email must be at most 254 characters')
    .pipe(z.email('Enter a valid email address'));

/** Real calendar date in YYYY-MM-DD form (rejects e.g. 2026-02-30). */
const isoDate = (label: string, missingMessage: string) =>
  z.iso.date({
    error: (issue) =>
      issue.input === undefined || issue.input === null || issue.input === ''
        ? missingMessage
        : `${label} must be a valid date (YYYY-MM-DD)`,
  });

/**
 * Money amount. Accepts a number or a numeric string ("1250.50"), but never
 * NaN/Infinity, negatives, zero, or more than 2 decimal places.
 */
const moneyAmount = (label: string, missingMessage: string) =>
  z
    .union(
      [
        z.number(),
        z
          .string()
          .trim()
          .regex(/^\d+(\.\d+)?$/)
          .transform(Number),
      ],
      {
        error: (issue) =>
          issue.input === undefined || issue.input === null || issue.input === ''
            ? missingMessage
            : `${label} must be a number`,
      }
    )
    .pipe(
      z
        .number()
        .positive(`${label} must be greater than 0`)
        .max(1_000_000, `${label} must be at most 1,000,000`)
        .refine(
          (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6,
          `${label} can have at most 2 decimal places`
        )
    );

// ---------- Auth ----------

const MISSING_REGISTER = 'Missing required fields';

/**
 * Rules come from @condopay/shared — the same list drives the web
 * checklist, so client and server can't drift apart.
 * One issue per failing rule (all appear in `details`; first is `error`).
 */
export const PasswordSchema = z
  .string({ error: missingOr(MISSING_REGISTER, 'Password must be text') })
  .superRefine((password, ctx) => {
    for (const message of getPasswordErrors(password)) {
      ctx.addIssue({ code: 'custom', message });
    }
  });

export const RegisterSchema = body(
  {
    email: email(MISSING_REGISTER),
    password: PasswordSchema,
    firstName: requiredText('First name', 80, MISSING_REGISTER),
    lastName: requiredText('Last name', 80, MISSING_REGISTER),
    // Optional: blank or missing is stored as NULL
    phone: z
      .string({ error: 'Phone must be text' })
      .trim()
      .max(30, 'Phone must be at most 30 characters')
      .nullish()
      .transform((v) => v || null),
    // Chosen from GET /api/buildings — registration no longer creates buildings
    buildingId: z.uuid({ error: missingOr(MISSING_REGISTER, 'Select a valid building') }),
    unitNo: requiredText('Unit number', 20, MISSING_REGISTER),
    monthlyRent: moneyAmount('Monthly rent', MISSING_REGISTER),
    leaseStart: isoDate('Lease start', MISSING_REGISTER),
    leaseEnd: isoDate('Lease end', MISSING_REGISTER),
  },
  MISSING_REGISTER
)
  // YYYY-MM-DD strings compare correctly as plain strings
  .refine((d) => d.leaseEnd > d.leaseStart, {
    message: 'Lease end must be after lease start',
    path: ['leaseEnd'],
  });

const MISSING_LOGIN = 'Email and password are required';

export const LoginSchema = body(
  {
    email: email(MISSING_LOGIN),
    // Not checked against the strength rules — older passwords must still work
    password: z
      .string({ error: missingOr(MISSING_LOGIN, 'Password must be text') })
      .min(1, MISSING_LOGIN)
      .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`),
  },
  MISSING_LOGIN
);

// ---------- Buildings ----------

export const BUILDING_NAME_MAX = 120;

/**
 * Canonical building name: trimmed, inner whitespace collapsed to one space.
 * Must match the normalization in migration 003 so the case-insensitive
 * unique index treats "Sunset  Condos" and "sunset condos" as the same.
 */
export const normalizeBuildingName = (name: string) => name.trim().replace(/\s+/g, ' ');

export const CreateBuildingSchema = body(
  {
    name: requiredText('Building name', BUILDING_NAME_MAX, 'Building name is required').transform(
      normalizeBuildingName
    ),
  },
  'Building name is required'
);

// ---------- Payments ----------

export const PAYMENT_NOTE_MAX = 500;

/** Admin records a manual payment (cash / cheque / e-Transfer received). */
export const RecordManualPaymentSchema = body(
  {
    amount: moneyAmount('Amount', 'Amount is required'),
    // Optional: blank or missing is stored as NULL
    note: z
      .string({ error: 'Note must be text' })
      .trim()
      .max(PAYMENT_NOTE_MAX, `Note must be at most ${PAYMENT_NOTE_MAX} characters`)
      .nullish()
      .transform((v) => v || null),
  },
  'Amount is required'
);

// ---------- Shared ----------

/** `:id` route param — must be a UUID (all our primary keys are). */
export const IdParamSchema = z.object({
  id: z.uuid('Invalid id'),
});

// ---------- Tenants ----------

export const TenantStatusSchema = body(
  {
    status: z.enum(['pending', 'active', 'inactive'], { error: 'Invalid status' }),
  },
  'Invalid status'
);

// ---------- Maintenance ----------

export const MAINTENANCE_CATEGORIES = [
  'general',
  'plumbing',
  'electrical',
  'hvac',
  'appliance',
  'pest',
  'other',
] as const;

const MISSING_MAINTENANCE = 'Title and description are required';

/** Case-insensitive enum with a default, e.g. "Plumbing" → "plumbing". */
const lowercaseEnum = <T extends readonly [string, ...string[]]>(
  values: T,
  fallback: T[number],
  message: string
) =>
  z
    .string({ error: message })
    .trim()
    .toLowerCase()
    .pipe(z.enum(values, { error: message }))
    .default(fallback);

export const CreateMaintenanceSchema = body(
  {
    title: requiredText('Title', 120, MISSING_MAINTENANCE).pipe(
      z.string().min(3, 'Title must be at least 3 characters')
    ),
    description: requiredText('Description', 2000, MISSING_MAINTENANCE).pipe(
      z.string().min(10, 'Description must be at least 10 characters')
    ),
    category: lowercaseEnum(MAINTENANCE_CATEGORIES, 'general', 'Invalid category'),
    priority: lowercaseEnum(['low', 'normal', 'urgent'], 'normal', 'Invalid priority'),
  },
  MISSING_MAINTENANCE
);

export const MaintenanceStatusSchema = body(
  {
    status: z.enum(['open', 'in_progress', 'resolved', 'cancelled'], {
      error: 'Invalid status',
    }),
  },
  'Invalid status'
);
