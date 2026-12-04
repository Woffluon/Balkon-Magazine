import { z } from 'zod'

/**
 * Environment Variable Validation
 *
 * Centralized validation for all environment variables using Zod schemas.
 * Ensures type safety and catches configuration errors early at application startup.
 *
 * @throws {Error} If any required environment variable is missing or invalid
 */

const emptyStringToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val

const envSchema = z.object({
  // Supabase configuration (required)
  NEXT_PUBLIC_SUPABASE_URL: z
    .string()
    .url('NEXT_PUBLIC_SUPABASE_URL must be a valid URL'),

  NEXT_PUBLIC_SUPABASE_ANON_KEY: z
    .string()
    .min(1, 'NEXT_PUBLIC_SUPABASE_ANON_KEY cannot be empty'),

  // Storage Provider configuration
  NEXT_PUBLIC_STORAGE_PROVIDER: z
    .enum(['supabase', 'r2'])
    .default('supabase'),

  NEXT_PUBLIC_R2_PUBLIC_URL: z.preprocess(
    emptyStringToUndefined,
    z.string().url('NEXT_PUBLIC_R2_PUBLIC_URL must be a valid URL').optional()
  ),

  // Node environment (required)
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),

  // Site URL (optional)
  NEXT_PUBLIC_SITE_URL: z.preprocess(
    emptyStringToUndefined,
    z.string().url('NEXT_PUBLIC_SITE_URL must be a valid URL').optional()
  ),

  // Google verification (optional)
  NEXT_PUBLIC_GOOGLE_VERIFICATION: z
    .string()
    .optional(),

  // PDF.js worker URL (optional, has default)
  NEXT_PUBLIC_PDFJS_WORKER_URL: z
    .string()
    .default('/pdf.worker.min.mjs'),
})

export type Env = z.infer<typeof envSchema>

function validateEnv(): Env {
  const isTestContext =
    process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT)

  const envVars = {
    NEXT_PUBLIC_SUPABASE_URL:
      process.env.NEXT_PUBLIC_SUPABASE_URL ??
      (isTestContext ? 'http://localhost:54321' : undefined),
    NEXT_PUBLIC_SUPABASE_ANON_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      (isTestContext ? 'test-anon-key' : undefined),
    NODE_ENV: process.env.NODE_ENV ?? (isTestContext ? 'test' : undefined),
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_GOOGLE_VERIFICATION: process.env.NEXT_PUBLIC_GOOGLE_VERIFICATION,
    NEXT_PUBLIC_PDFJS_WORKER_URL: process.env.NEXT_PUBLIC_PDFJS_WORKER_URL,
    NEXT_PUBLIC_STORAGE_PROVIDER: process.env.NEXT_PUBLIC_STORAGE_PROVIDER,
    NEXT_PUBLIC_R2_PUBLIC_URL: process.env.NEXT_PUBLIC_R2_PUBLIC_URL,
  }

  const result = envSchema.safeParse(envVars)

  if (!result.success) {
    const errors = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n')

    throw new Error(
      `Environment variable validation failed:\n${errors}\n\n` +
      `Please check your .env.local file and ensure all required variables are set correctly.`
    )
  }

  return result.data
}

export const env = validateEnv()

export default env
