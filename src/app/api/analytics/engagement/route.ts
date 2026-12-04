import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { createPublicClient } from '@/lib/supabase/server'
import { logger } from '@/lib/services/Logger'
import { rateLimiter } from '@/lib/services/rateLimiting'
import { PageEngagementBatchSchema, UUIDSchema } from '@/lib/validators'

const VIEWER_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30

export async function POST(request: Request) {
  try {
    const clientIp = request.headers.get('x-real-ip')?.trim() || 'unknown'

    if (!rateLimiter.checkAndConsumeEngagement(clientIp)) {
      return NextResponse.json(
        { ok: false, error: 'Too many requests' },
        { status: 429 }
      )
    }

    let rawBody: unknown
    try {
      const text = await request.text()
      rawBody = JSON.parse(text)
    } catch {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON payload' },
        { status: 400 }
      )
    }

    const validationResult = PageEngagementBatchSchema.safeParse(rawBody)
    if (!validationResult.success) {
      return NextResponse.json(
        { ok: false, error: 'Invalid engagement payload' },
        { status: 400 }
      )
    }

    const cookieStore = await cookies()
    const existingSessionId = cookieStore.get('viewer_session')?.value
    const hasValidSession = Boolean(
      existingSessionId && UUIDSchema.safeParse(existingSessionId).success
    )
    const sessionId = hasValidSession ? existingSessionId! : crypto.randomUUID()

    const supabase = createPublicClient()
    const rows = validationResult.data.map((event) => ({
      session_id: sessionId,
      magazine_id: event.magazineId,
      page_number: event.pageNumber,
      duration_seconds: event.durationSeconds,
    }))

    const { error } = await supabase
      .from('page_engagement')
      .insert(rows)

    if (error) {
      logger.error('Failed to insert page engagement events', {
        component: 'engagement-route',
        errorCode: error.code,
        error: error.message,
      })
      return NextResponse.json(
        { ok: false, error: 'Failed to record engagement' },
        { status: 500 }
      )
    }

    const response = NextResponse.json({ ok: true }, { status: 200 })

    if (!hasValidSession) {
      response.cookies.set('viewer_session', sessionId, {
        maxAge: VIEWER_COOKIE_MAX_AGE_SECONDS,
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
      })
    }

    return response
  } catch (error) {
    logger.error('Unexpected error in engagement API route', {
      component: 'engagement-route',
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { ok: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}
