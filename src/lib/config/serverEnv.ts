import 'server-only'

import { z } from 'zod'

const serverEnvSchema = z.object({
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(1, 'SUPABASE_SERVICE_ROLE_KEY cannot be empty'),
})

const r2ServerEnvSchema = z
  .object({
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_ACCOUNT_ID: z.string().optional(),
    R2_BUCKET_NAME: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (process.env.NEXT_PUBLIC_STORAGE_PROVIDER === 'r2') {
      const requiredKeys: Array<keyof typeof data> = [
        'R2_ACCESS_KEY_ID',
        'R2_SECRET_ACCESS_KEY',
        'R2_ACCOUNT_ID',
        'R2_BUCKET_NAME',
      ]
      for (const key of requiredKeys) {
        const value = data[key]
        if (!value || value.trim().length === 0) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} is required when NEXT_PUBLIC_STORAGE_PROVIDER is 'r2'`,
          })
        }
      }
    }
  })

export type ServerEnv = z.infer<typeof serverEnvSchema>
export type R2ServerEnv = z.infer<typeof r2ServerEnvSchema>

let cached: ServerEnv | null = null
let cachedR2: R2ServerEnv | null = null

function validateServerEnv(): ServerEnv {
  const envVars = {
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }

  const result = serverEnvSchema.safeParse(envVars)

  if (!result.success) {
    const errors = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n')

    throw new Error(
      `Server environment variable validation failed:\n${errors}\n\n` +
        `Please set the missing variables in your deployment environment.`
    )
  }

  return result.data
}

export function getServerEnv(): ServerEnv {
  if (cached) return cached
  cached = validateServerEnv()
  return cached
}

export function getR2ServerEnv(): R2ServerEnv {
  if (cachedR2) return cachedR2

  const result = r2ServerEnvSchema.safeParse({
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
  })

  if (!result.success) {
    const errors = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n')

    throw new Error(
      `R2 server environment variable validation failed:\n${errors}\n\n` +
        `Please set the missing R2 variables in your deployment environment.`
    )
  }

  cachedR2 = result.data
  return cachedR2
}
