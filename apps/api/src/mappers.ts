/**
 * Row → API shape mappers.
 *
 * Postgres columns are snake_case; JSON responses use camelCase.
 * Keeping each mapping in one place means a schema change is a one-file fix.
 */

import type { AuthUser } from './types.js';

/**
 * Safe user shape for clients. Explicitly picks fields, so columns like
 * password_hash can never leak even if a query selects them.
 */
export function mapUser(row: Record<string, unknown>): AuthUser {
  return {
    id: row.id as string,
    email: row.email as string,
    role: row.role as AuthUser['role'],
    status: row.status as AuthUser['status'],
    firstName: row.first_name as string,
    lastName: row.last_name as string,
    phone: (row.phone as string) ?? null,
  };
}
