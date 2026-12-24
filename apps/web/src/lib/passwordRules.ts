/**
 * Password rules for the register UI.
 *
 * Defined once in @condopay/shared (packages/shared/src/passwordRules.ts)
 * and used by both this app and the API, so the checklist always matches
 * what the server enforces.
 */

export {
  getPasswordChecks,
  isPasswordValid,
  passwordValidationError,
  PASSWORD_RULES,
  type PasswordChecks,
} from '@condopay/shared';
