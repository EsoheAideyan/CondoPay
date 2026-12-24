/**
 * Password rules — the single source of truth for both apps.
 *
 * - Web (RegisterPage): live checklist uses `label` + `test`.
 * - API (validation.ts): rejects passwords using `message` + `test`.
 *
 * To add or change a rule, edit this list only; both apps follow.
 * Order matters: it's the checklist order, and the API reports the
 * first failing rule as the main error message.
 */

export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordRule {
  /** Stable identifier (used as React key and in PasswordChecks) */
  key: string;
  /** Short checklist text shown while typing */
  label: string;
  /** Full error message when the rule fails */
  message: string;
  test: (password: string) => boolean;
}

export const PASSWORD_RULES = [
  {
    key: 'minLength',
    label: 'At least 8 characters',
    message: 'Password must be at least 8 characters',
    test: (p: string) => p.length >= 8,
  },
  {
    key: 'maxLength',
    label: `At most ${PASSWORD_MAX_LENGTH} characters`,
    message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
    test: (p: string) => p.length <= PASSWORD_MAX_LENGTH,
  },
  {
    key: 'hasLetter',
    label: 'At least one letter',
    message: 'Password must include at least one letter',
    test: (p: string) => /[a-zA-Z]/.test(p),
  },
  {
    key: 'hasNumber',
    label: 'At least one number',
    message: 'Password must include at least one number',
    test: (p: string) => /\d/.test(p),
  },
  {
    key: 'hasSpecial',
    label: 'At least one special character (!@#$…)',
    message: 'Password must include at least one special character (e.g. !@#$)',
    test: (p: string) => /[^a-zA-Z0-9]/.test(p),
  },
] as const satisfies readonly PasswordRule[];

export type PasswordRuleKey = (typeof PASSWORD_RULES)[number]['key'];

/** Pass/fail for every rule, e.g. { minLength: true, hasNumber: false, … } */
export type PasswordChecks = Record<PasswordRuleKey, boolean>;

export function getPasswordChecks(password: string): PasswordChecks {
  return Object.fromEntries(
    PASSWORD_RULES.map((rule) => [rule.key, rule.test(password)])
  ) as PasswordChecks;
}

/** Every rule that fails, in order (empty array = valid). */
export function getPasswordErrors(password: string): string[] {
  return PASSWORD_RULES.filter((rule) => !rule.test(password)).map(
    (rule) => rule.message
  );
}

export function isPasswordValid(password: string): boolean {
  return getPasswordErrors(password).length === 0;
}

/** First problem as a human-readable message, or null if valid. */
export function passwordValidationError(password: string): string | null {
  if (!password) return 'Password is required';
  return getPasswordErrors(password)[0] ?? null;
}
