import { z } from 'zod'
import { ValidationError } from '@/lib/errors/AppError'
import { getErrorEntry } from '@/lib/constants/errorCatalog'

/**
 * Parses and validates FormData using a Zod schema.
 *
 * Preserves raw FormData string and File values without generic pre-coercion so
 * schemas explicitly declare coercion via z.coerce.number() / z.stringbool().
 *
 * @template T - The expected output type (inferred from schema)
 * @param formData - The FormData object to parse
 * @param schema - The Zod schema to validate against
 * @returns The validated and typed data
 * @throws {ValidationError} If validation fails
 */
export function parseFormDataWithZod<T>(
  formData: FormData,
  schema: z.ZodSchema<T>
): T {
  const data: Record<string, unknown> = {}

  for (const [key, value] of formData.entries()) {
    data[key] = value
  }

  try {
    return schema.parse(data)
  } catch (error) {
    if (error instanceof z.ZodError) {
      const firstError = error.issues[0]
      const fieldName = firstError?.path.map(String).join('.') || ''
      const zodMessage = firstError?.message || ''

      const errorEntry = getErrorEntry('VALIDATION_INVALID_FORMAT')
      const userMessage = zodMessage || errorEntry.userMessage

      const technicalMessage = fieldName
        ? `Validation failed for field '${fieldName}': ${firstError?.code ?? 'invalid'} - ${zodMessage}`
        : `Validation failed: ${firstError?.code ?? 'invalid'} - ${zodMessage}`

      throw new ValidationError(
        technicalMessage,
        fieldName || 'unknown',
        firstError?.code ?? 'invalid_input',
        userMessage,
        { zodError: error.issues }
      )
    }
    throw error
  }
}

/**
 * Validates data against a Zod schema without throwing
 */
export function safeValidate<T>(
  data: unknown,
  schema: z.ZodSchema<T>
): { success: true; data: T } | { success: false; error: z.ZodError } {
  const result = schema.safeParse(data)

  if (result.success) {
    return { success: true, data: result.data }
  } else {
    return { success: false, error: result.error }
  }
}
