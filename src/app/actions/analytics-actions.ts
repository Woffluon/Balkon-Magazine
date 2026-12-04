'use server'

import { createHash } from 'node:crypto'
import { headers, cookies } from 'next/headers'
import { unstable_rethrow } from 'next/navigation'
import { z } from 'zod'
import { createPublicClient } from '@/lib/supabase/server'
import { logger } from '@/lib/services/Logger'
import { ValidationError } from '@/lib/errors/AppError'
import { ErrorHandler, type Result } from '@/lib/errors/errorHandler'
import { rateLimiter } from '@/lib/services/rateLimiting'
import { requireAdmin } from '@/lib/services/authorization'
import { PageEngagementBatchSchema, UUIDSchema, type PageEngagementEvent } from '@/lib/validators'

const VIEWER_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30

const AnalyticsDaysSchema = z.number().int().min(1).max(365)
const AnalyticsDateRangeSchema = z
  .object({
    start: z.string().min(1),
    end: z.string().min(1),
  })
  .refine(({ start, end }) => {
    const startMs = Date.parse(start)
    const endMs = Date.parse(end)
    return !Number.isNaN(startMs) && !Number.isNaN(endMs) && startMs <= endMs
  }, 'Geçersiz tarih aralığı.')

const DaysOrRangeSchema = z.union([AnalyticsDaysSchema, AnalyticsDateRangeSchema])
const NullableMagazineIdSchema = UUIDSchema.nullable()

function isUuid(value: string): boolean {
  return UUIDSchema.safeParse(value).success
}

function hashAnalyticsValue(value: string): string {
  const daySalt = new Date().toISOString().slice(0, 10)
  return createHash('sha256')
    .update(`${daySalt}:${value}`)
    .digest('hex')
}

function getUserAgentFamily(userAgent: string): string {
  const normalized = userAgent.toLowerCase()

  if (normalized.includes('iphone') || normalized.includes('android mobile')) {
    return 'Mobil'
  }

  if (normalized.includes('ipad') || normalized.includes('tablet') || normalized.includes('android')) {
    return 'Tablet'
  }

  if (!userAgent || userAgent === 'unknown-ua') {
    return 'Bilinmeyen'
  }

  return 'Masaüstü'
}

/**
 * Tracks a magazine view. To be called from the public magazine reader page.
 * Uses the increment_magazine_view RPC function.
 */
export async function trackMagazineView(magazineId: string): Promise<Result<void>> {
  try {
    if (!isUuid(magazineId)) {
      const validationError = new ValidationError(
        'Invalid magazine id',
        'magazineId',
        'uuid',
        'Geçersiz dergi kimliği.'
      )
      return ErrorHandler.failure(validationError)
    }

    const headerList = await headers()
    const viewerIp = headerList.get('x-real-ip')?.trim() || 'unknown-ip'
    const userAgent = headerList.get('user-agent') || 'unknown-ua'
    const rateLimitKey = `${magazineId}:${viewerIp}`

    if (!rateLimiter.checkAndConsumeViewTracking(rateLimitKey)) {
      return ErrorHandler.success(undefined)
    }

    const cookieStore = await cookies()
    let sessionId = cookieStore.get('viewer_session')?.value

    if (!sessionId || !isUuid(sessionId)) {
      sessionId = crypto.randomUUID()
      cookieStore.set('viewer_session', sessionId, {
        maxAge: VIEWER_COOKIE_MAX_AGE_SECONDS,
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
      })
    }

    const supabase = createPublicClient()

    const { error } = await supabase.rpc('increment_magazine_view', {
      p_magazine_id: magazineId,
      p_session_id: sessionId,
      p_viewer_ip_hash: hashAnalyticsValue(viewerIp),
      p_user_agent_family: getUserAgentFamily(userAgent),
    })

    if (error) {
      logger.error('Failed to track magazine view', {
        operation: 'trackMagazineView',
        magazineId,
        errorCode: error.code,
        errorMessage: error.message,
      })
      const appError = ErrorHandler.handleSupabaseError(error, 'insert', 'magazine_views')
      return ErrorHandler.failure(appError)
    }

    return ErrorHandler.success(undefined)
  } catch (error) {
    unstable_rethrow(error)
    const appError = ErrorHandler.handleUnknownError(error)
    logger.error('Unexpected error tracking magazine view', {
      operation: 'trackMagazineView',
      magazineId,
      error: appError,
    })
    return ErrorHandler.failure(appError)
  }
}

/**
 * Analytics Data Types
 */
export interface MagazineViewStats {
  id: string
  title: string
  issue_number: number
  total_views: number
}

export interface DailyViewStats {
  date: string
  views: number
  unique_views: number
}

export interface DeviceStats {
  device: string
  count: number
}

export interface AnalyticsDashboardData {
  total_views: number
  unique_visitors: number
  daily_stats: DailyViewStats[]
  top_magazines: MagazineViewStats[]
  device_stats: DeviceStats[]
  totalViewsAllTime: number
}

/**
 * Fetches analytics data for the admin dashboard.
 * Supports filtering by days or specific date range and magazine.
 */
export async function getAnalyticsDashboardData(
  daysOrRange: number | { start: string; end: string } = 30,
  magazineId: string | null = null
): Promise<Result<AnalyticsDashboardData>> {
  try {
    const { supabase } = await requireAdmin()

    const parsedRange = DaysOrRangeSchema.safeParse(daysOrRange)
    if (!parsedRange.success) {
      throw new ValidationError(
        'Invalid analytics date range or days parameter',
        'daysOrRange',
        'range',
        'Geçersiz analiz tarih aralığı.'
      )
    }

    const parsedMagazineId = NullableMagazineIdSchema.safeParse(magazineId)
    if (!parsedMagazineId.success) {
      throw new ValidationError(
        'Invalid magazineId filter',
        'magazineId',
        'uuid',
        'Geçersiz dergi kimliği.'
      )
    }

    let startDateStr: string
    let endDateStr: string = new Date().toISOString()

    if (typeof parsedRange.data === 'number') {
      const startDate = new Date()
      startDate.setDate(startDate.getDate() - parsedRange.data)
      startDateStr = startDate.toISOString()
    } else {
      startDateStr = new Date(parsedRange.data.start).toISOString()
      endDateStr = new Date(parsedRange.data.end).toISOString()
    }

    const { data: analyticsData, error: rpcErr } = await supabase.rpc('get_advanced_analytics', {
      p_start_date: startDateStr,
      p_end_date: endDateStr,
      p_magazine_id: parsedMagazineId.data,
    })

    if (rpcErr) {
      logger.error('Failed to call get_advanced_analytics RPC', {
        operation: 'getAnalyticsDashboardData',
        error: rpcErr,
      })
      throw rpcErr
    }

    const result: AnalyticsDashboardData = {
      ...analyticsData,
      totalViewsAllTime: analyticsData.total_views_all_time || 0,
    }

    return ErrorHandler.success(result)
  } catch (error) {
    unstable_rethrow(error)
    const appError = ErrorHandler.handleUnknownError(error)
    logger.error('Failed to fetch analytics data', {
      operation: 'getAnalyticsDashboardData',
      error: appError,
    })
    return ErrorHandler.failure(appError)
  }
}

/**
 * Tracks a batch of page engagement events. Called from client hook.
 */
export async function trackPageEngagement(events: PageEngagementEvent[]): Promise<Result<void>> {
  try {
    const validationResult = PageEngagementBatchSchema.safeParse(events)
    if (!validationResult.success) {
      const appError = new ValidationError(
        'Invalid page engagement payload',
        'events',
        'validation',
        'Geçersiz sayfa etkileşimi verisi.',
        { zodError: validationResult.error.issues }
      )
      logger.warn('Validation failed for page engagement events', {
        operation: 'trackPageEngagement',
        errors: validationResult.error.issues,
      })
      return ErrorHandler.failure(appError)
    }

    const validatedEvents = validationResult.data

    const cookieStore = await cookies()
    let sessionId = cookieStore.get('viewer_session')?.value

    if (!sessionId || !isUuid(sessionId)) {
      sessionId = crypto.randomUUID()
      cookieStore.set('viewer_session', sessionId, {
        maxAge: VIEWER_COOKIE_MAX_AGE_SECONDS,
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
      })
    }

    const supabase = createPublicClient()

    const rows = validatedEvents.map((event) => ({
      session_id: sessionId,
      magazine_id: event.magazineId,
      page_number: event.pageNumber,
      duration_seconds: event.durationSeconds,
    }))

    const { error } = await supabase
      .from('page_engagement')
      .insert(rows)

    if (error) {
      logger.error('Failed to write page engagement to database', {
        operation: 'trackPageEngagement',
        errorCode: error.code,
        errorMessage: error.message,
      })
      const appError = ErrorHandler.handleSupabaseError(error, 'insert', 'page_engagement')
      return ErrorHandler.failure(appError)
    }

    return ErrorHandler.success(undefined)
  } catch (error) {
    unstable_rethrow(error)
    const appError = ErrorHandler.handleUnknownError(error)
    logger.error('Unexpected error tracking page engagement', {
      operation: 'trackPageEngagement',
      error: appError,
    })
    return ErrorHandler.failure(appError)
  }
}

export interface PageAnalyticsData {
  page_number: number
  total_views: number
  unique_viewers: number
  average_duration_seconds: number
}

/**
 * Fetches page view drop-off and engagement heatmaps for the admin dashboard.
 */
export async function getPageAnalytics(
  magazineId: string,
  days: number
): Promise<Result<PageAnalyticsData[]>> {
  try {
    const { supabase } = await requireAdmin()

    const parsedMagazineId = UUIDSchema.safeParse(magazineId)
    if (!parsedMagazineId.success) {
      throw new ValidationError(
        'Invalid magazine id',
        'magazineId',
        'uuid',
        'Geçersiz dergi kimliği.'
      )
    }

    const parsedDays = AnalyticsDaysSchema.safeParse(days)
    if (!parsedDays.success) {
      throw new ValidationError(
        'Invalid days parameter',
        'days',
        'range',
        'Geçersiz gün aralığı.'
      )
    }

    const { data, error } = await supabase.rpc('get_page_analytics', {
      p_magazine_id: parsedMagazineId.data,
      p_days: parsedDays.data,
    })

    if (error) {
      logger.error('Failed to fetch page analytics', {
        operation: 'getPageAnalytics',
        magazineId: parsedMagazineId.data,
        days: parsedDays.data,
        error,
      })
      const appError = ErrorHandler.handleSupabaseError(error, 'select', 'page_engagement')
      return ErrorHandler.failure(appError)
    }

    return ErrorHandler.success(data as PageAnalyticsData[])
  } catch (error) {
    unstable_rethrow(error)
    const appError = ErrorHandler.handleUnknownError(error)
    logger.error('Unexpected error fetching page analytics', {
      operation: 'getPageAnalytics',
      magazineId,
      days,
      error: appError,
    })
    return ErrorHandler.failure(appError)
  }
}
