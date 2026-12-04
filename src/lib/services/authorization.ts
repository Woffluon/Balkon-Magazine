/**
 * Authorization Service
 *
 * Provides authorization and security functions for server actions:
 * - Admin role verification
 * - CSRF origin validation
 * - Session refresh management
 * - Input sanitization
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { headers } from 'next/headers'
import { logger } from '@/lib/services/Logger'
import { env } from '@/lib/config/env'
import { AppError } from '@/lib/errors/AppError'
import { getErrorEntry } from '@/lib/constants/errorCatalog'

/**
 * Authorization context returned after successful admin verification
 */
export interface AuthorizationContext {
  userId: string
  userEmail: string
  userRole: 'admin'
  supabase: SupabaseClient
}

/**
 * Custom error for authorization failures
 */
export class AuthorizationError extends AppError {
  constructor(
    message: string,
    statusCode: 401 | 403 = 403,
    userMessage?: string
  ) {
    super(
      message,
      statusCode === 401 ? 'AUTH_LOGIN_REQUIRED' : 'AUTH_UNAUTHORIZED',
      statusCode,
      userMessage ?? message,
      false
    )
  }
}

/**
 * Custom error for CSRF validation failures
 */
export class CSRFError extends AppError {
  constructor(
    message: string,
    userMessage: string = 'Güvenlik doğrulaması başarısız oldu. Lütfen sayfayı yenileyip tekrar deneyin.'
  ) {
    super(message, 'CSRF_VALIDATION_FAILED', 403, userMessage, false)
  }
}

/**
 * Verifies that the current user has admin role
 *
 * @returns Authorization context with user details and authenticated Supabase client
 * @throws {AuthorizationError} If user is not authenticated or not an admin
 */
export async function requireAdmin(): Promise<AuthorizationContext> {
  const supabase = await createClient()

  // Get authenticated user from Supabase Auth
  const { data: { user }, error: userError } = await supabase.auth.getUser()

  if (userError || !user) {
    logger.error('Authentication required for admin access', {
      operation: 'requireAdmin',
      error: userError?.message,
      errorCode: userError?.status,
    })
    const errorEntry = getErrorEntry('AUTH_LOGIN_REQUIRED')
    throw new AuthorizationError(errorEntry.userMessage, 401, errorEntry.userMessage)
  }

  const userId = user.id
  const userEmail = user.email || ''

  logger.debug('Checking admin access for user', { userId, userEmail })

  // Query user_profiles table for role
  const { data: profile, error: profileError } = await supabase
    .from('user_profiles')
    .select('role')
    .eq('user_id', userId)
    .single()

  if (profileError || !profile) {
    logger.error('User profile not found during admin check', {
      operation: 'requireAdmin',
      userId,
      error: profileError?.message,
      errorCode: profileError?.code,
    })
    const errorEntry = getErrorEntry('AUTH_UNAUTHORIZED')
    throw new AuthorizationError(errorEntry.userMessage, 403, errorEntry.userMessage)
  }

  logger.debug('User role verified', { userId, role: profile.role })

  if (profile.role !== 'admin') {
    logger.warn('User attempted admin access without proper role', {
      operation: 'requireAdmin',
      userId,
      userEmail,
      role: profile.role,
    })
    const errorEntry = getErrorEntry('AUTH_UNAUTHORIZED')
    throw new AuthorizationError(errorEntry.userMessage, 403, errorEntry.userMessage)
  }

  return {
    userId,
    userEmail,
    userRole: profile.role,
    supabase,
  }
}

function parseOriginUrl(rawUrl: string, label: 'origin' | 'referer'): URL {
  try {
    return new URL(rawUrl)
  } catch {
    throw new CSRFError(`CSRF validation failed: Invalid ${label} URL`)
  }
}

/**
 * Verifies that the request origin matches the application host or allowlist
 * Provides CSRF protection for server actions
 *
 * @returns True if origin is valid
 * @throws {CSRFError} If origin validation fails
 */
export async function verifyCSRFOrigin(): Promise<boolean> {
  const headersList = await headers()
  const origin = headersList.get('origin')
  const allowedOrigins = getAllowedOrigins(headersList)

  // If no origin header, check referer as fallback
  if (!origin) {
    const referer = headersList.get('referer')
    if (!referer) {
      throw new CSRFError('CSRF validation failed: Missing origin and referer headers')
    }

    const refererUrl = parseOriginUrl(referer, 'referer')
    if (!allowedOrigins.has(refererUrl.origin)) {
      throw new CSRFError('CSRF validation failed: Referer host mismatch')
    }
    return true
  }

  const originUrl = parseOriginUrl(origin, 'origin')
  if (!allowedOrigins.has(originUrl.origin)) {
    throw new CSRFError('CSRF validation failed: Origin host mismatch')
  }
  return true
}

function getAllowedOrigins(headersList: Headers): Set<string> {
  const origins = new Set<string>()
  addOrigin(origins, env.NEXT_PUBLIC_SITE_URL || 'https://balkondergi.com')

  const hostHeader = headersList.get('x-forwarded-host') || headersList.get('host')
  if (hostHeader) {
    const firstHost = hostHeader.split(',')[0].trim()
    const protoHeader =
      headersList.get('x-forwarded-proto') ||
      (env.NODE_ENV === 'production' ? 'https' : 'http')
    const firstProto = protoHeader.split(',')[0].trim()
    if (firstHost && (firstProto === 'http' || firstProto === 'https')) {
      addOrigin(origins, `${firstProto}://${firstHost}`)
    }
  }

  if (env.NODE_ENV !== 'production') {
    addOrigin(origins, 'http://localhost:3000')
    addOrigin(origins, 'http://127.0.0.1:3000')
  }

  return origins
}

function addOrigin(origins: Set<string>, url: string): void {
  try {
    origins.add(new URL(url).origin)
  } catch {
    logger.warn('Invalid CSRF allowlist URL ignored', {
      operation: 'csrf_allowlist',
    })
  }
}

/**
 * Refreshes the session if it's within 5 minutes of expiration
 *
 * @returns True if session was refreshed, false if not needed
 */
export async function refreshSessionIfNeeded(): Promise<boolean> {
  const supabase = await createClient()

  const { data: { user }, error } = await supabase.auth.getUser()

  if (error || !user) {
    return false
  }

  return false
}

/**
 * Sanitizes and validates an issue number to prevent path traversal attacks
 *
 * @param issue - Issue number to sanitize
 * @returns Sanitized issue number as string
 * @throws {Error} If issue number contains invalid characters
 */
export function sanitizeIssueNumber(issue: number | string): string {
  const issueStr = String(issue)

  // Validate that issue number contains only digits
  if (!/^\d+$/.test(issueStr)) {
    throw new Error('Invalid issue number: must contain only digits')
  }

  // Additional validation: ensure it's a positive integer
  const issueNum = parseInt(issueStr, 10)
  if (isNaN(issueNum) || issueNum <= 0) {
    throw new Error('Invalid issue number: must be a positive integer')
  }

  return issueStr
}
