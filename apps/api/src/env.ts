/**
 * Validated environment configuration.
 *
 * Checked once at startup: if anything required is missing or unsafe, the
 * process exits immediately with a clear list of problems — instead of
 * starting "healthy" and failing later on the first request that needs it.
 *
 * Everything else imports `env` from here rather than reading process.env.
 */

// Side-effect import: loads .env before process.env is read below.
// (ES imports run before the importing file's body.)
import 'dotenv/config';
import { z } from 'zod';

const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z
    .string({ error: 'is required' })
    .trim()
    .min(1, 'is required')
    .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// connection string'),
  // HS256 signing key: short secrets can be brute-forced offline from any token
  JWT_SECRET: z
    .string({ error: 'is required' })
    .min(32, 'must be at least 32 characters (use a long random value)'),
  JWT_EXPIRES_IN: z.string().trim().min(1).default('7d'),
  CORS_ORIGIN: optionalText,
  CORS_ORIGINS: optionalText,
  CORS_ORIGIN_PATTERN: optionalText
    .refine((v) => {
      if (!v) return true;
      try {
        new RegExp(v);
        return true;
      } catch {
        return false;
      }
    }, 'must be a valid regular expression')
    .refine(
      (v) => !v || (v.startsWith('^') && v.endsWith('$')),
      'must start with ^ and end with $ (match the whole origin)'
    ),
  PGSSLMODE: optionalText,
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  // The logger depends on env, so plain console output is used here.
  const problems = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.')} ${issue.message}`)
    .join('\n');
  console.error(`Invalid environment configuration:\n${problems}`);
  process.exit(1);
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === 'production';
