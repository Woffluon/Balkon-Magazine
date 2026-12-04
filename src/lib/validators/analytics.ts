import { z } from 'zod'
import { UUIDSchema } from './schemas'

/**
 * Zod validation schema for individual page engagement events.
 * Exposes strict controls over input type ranges.
 */
export const PageEngagementEventSchema = z.object({
  magazineId: UUIDSchema,
  pageNumber: z
    .number()
    .int('Sayfa numarası tam sayı olmalıdır.')
    .positive('Sayfa numarası 1 veya daha büyük olmalıdır.')
    .max(1000, 'Sayfa numarası en fazla 1000 olabilir.'),
  durationSeconds: z
    .number()
    .int('Okuma süresi tam sayı olmalıdır.')
    .nonnegative('Okuma süresi sıfır veya daha büyük olmalıdır.')
    .max(600, 'Okuma süresi en fazla 600 saniye olabilir.'),
})

/**
 * Zod validation schema for validating a batch array of page engagement events.
 */
export const PageEngagementBatchSchema = z
  .array(PageEngagementEventSchema)
  .min(1, 'En az bir sayfa etkileşimi gereklidir.')
  .max(50, 'Tek seferde en fazla 50 sayfa etkileşimi gönderilebilir.')

export type PageEngagementEvent = z.infer<typeof PageEngagementEventSchema>
