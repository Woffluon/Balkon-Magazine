import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createPublicClient } from '@/lib/supabase/server'
import { logger } from '@/lib/services/Logger'
import { rateLimiter } from '@/lib/services/rateLimiting'

const WebVitalPayloadSchema = z.object({
  id: z.string().trim().min(1).max(128).optional().default('unknown'),
  name: z.enum(['LCP', 'FID', 'CLS', 'FCP', 'TTFB', 'INP']),
  value: z.coerce.number().finite().nonnegative().max(120_000),
  path: z.string().trim().max(512).optional().default('/'),
  userAgent: z.string().trim().max(512).optional().default(''),
  timestamp: z.union([z.number().finite().nonnegative(), z.string().min(1)]).optional(),
})

export async function POST(request: Request) {
  try {
    const clientIp = request.headers.get('x-real-ip')?.trim() || 'unknown'

    if (!rateLimiter.checkAndConsumeVitals(clientIp)) {
      return NextResponse.json(
        { success: false, error: 'Too many requests' },
        { status: 429 }
      )
    }

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON payload' },
        { status: 400 }
      )
    }

    const parsed = WebVitalPayloadSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid payload' },
        { status: 400 }
      )
    }

    const { id, name, value, path, userAgent, timestamp } = parsed.data
    const createdAtDate = timestamp !== undefined ? new Date(timestamp) : new Date()

    if (Number.isNaN(createdAtDate.getTime())) {
      return NextResponse.json(
        { success: false, error: 'Invalid timestamp' },
        { status: 400 }
      )
    }

    const supabase = createPublicClient()
    const { error } = await supabase
      .from('performance_metrics')
      .insert({
        metric_id: id,
        name,
        value,
        path,
        user_agent: userAgent,
        created_at: createdAtDate.toISOString(),
      })

    if (error) {
      logger.error('Failed to save performance metrics to Supabase', {
        component: 'vitals-route',
        errorCode: error.code,
        error: error.message,
      })
      return NextResponse.json(
        { success: false, error: 'Failed to store metric' },
        { status: 500 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    logger.error('Error handling performance metrics POST request', {
      component: 'vitals-route',
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}
