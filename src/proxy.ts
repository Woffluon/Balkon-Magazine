import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { env } from '@/lib/config/env'
import { logger } from '@/lib/services/Logger'

function createNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
}

function getConnectSources(): string[] {
  const supabaseOrigin = new URL(env.NEXT_PUBLIC_SUPABASE_URL).origin
  const connectSources = [
    `'self'`,
    supabaseOrigin,
    'https://*.supabase.co',
    'https://*.ingest.sentry.io',
    'https://*.ingest.de.sentry.io',
    'https://va.vercel-scripts.com',
  ]

  if (env.NEXT_PUBLIC_R2_PUBLIC_URL) {
    try {
      connectSources.push(new URL(env.NEXT_PUBLIC_R2_PUBLIC_URL).origin)
    } catch {
      logger.warn('Invalid R2 public URL ignored for CSP', {
        operation: 'middleware.csp',
      })
    }
  }

  return connectSources
}

const STATIC_PUBLIC_CSP = buildCspHeader()

function buildCspHeader(nonce?: string): string {
  const connectSources = getConnectSources()
  const scriptSrc = nonce
    ? `script-src 'self' 'nonce-${nonce}' https://cdn.jsdelivr.net https://va.vercel-scripts.com`
    : `script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://va.vercel-scripts.com`
  const styleSrc = nonce
    ? `style-src 'self' 'nonce-${nonce}' https://fonts.googleapis.com`
    : `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`

  return [
    "default-src 'self'",
    scriptSrc,
    styleSrc,
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    `connect-src ${connectSources.join(' ')}`,
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
}

function applySecurityHeaders(
  response: NextResponse,
  csp: string,
  nonce?: string
): NextResponse {
  response.headers.set('Content-Security-Policy', csp)
  if (nonce) {
    response.headers.set('x-nonce', nonce)
  }
  return response
}

function redirectWithSecurityHeaders(
  path: string,
  request: NextRequest,
  sourceResponse: NextResponse,
  csp: string,
  nonce?: string
): NextResponse {
  const redirectResponse = NextResponse.redirect(new URL(path, request.url))
  for (const cookie of sourceResponse.cookies.getAll()) {
    redirectResponse.cookies.set(cookie)
  }
  return applySecurityHeaders(redirectResponse, csp, nonce)
}

/**
 * Proxy for authentication and session management
 *
 * Features:
 * - Static CSP on public routes to preserve ISR/static caching
 * - Strict nonce-based CSP and Supabase Auth session checks on /admin routes only
 * - Admin role check on /admin/login to prevent non-admin redirect loops
 * - Preserves refreshed cookies across NextResponse and redirects
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/')

  if (!isAdminRoute) {
    const response = NextResponse.next()
    return applySecurityHeaders(response, STATIC_PUBLIC_CSP)
  }

  const nonce = createNonce()
  const csp = buildCspHeader(nonce)
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-nonce', nonce)
  requestHeaders.set('Content-Security-Policy', csp)

  let response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  })

  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value)
          })
          response = NextResponse.next({
            request: {
              headers: requestHeaders,
            },
          })
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(name, value, options)
          })
        },
      },
    }
  )

  let user = null

  try {
    const { data, error } = await supabase.auth.getUser()

    if (error) {
      logger.error('Failed to verify user in middleware', {
        operation: 'middleware.getUser',
        pathname,
        error: error.message,
        errorCode: error.status,
      })

      if (pathname !== '/admin/login') {
        return redirectWithSecurityHeaders('/admin/login', request, response, csp, nonce)
      }

      return applySecurityHeaders(response, csp, nonce)
    }

    user = data.user
  } catch (error) {
    logger.error('Unexpected error in middleware during user verification', {
      operation: 'middleware.getUser',
      pathname,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })

    if (pathname !== '/admin/login') {
      return redirectWithSecurityHeaders('/admin/login', request, response, csp, nonce)
    }

    return applySecurityHeaders(response, csp, nonce)
  }

  if (!user && pathname !== '/admin/login') {
    return redirectWithSecurityHeaders('/admin/login', request, response, csp, nonce)
  }

  if (user && pathname === '/admin/login') {
    const { data: profile, error: profileError } = await supabase
      .from('user_profiles')
      .select('role')
      .eq('user_id', user.id)
      .maybeSingle()

    if (!profileError && profile?.role === 'admin') {
      return redirectWithSecurityHeaders('/admin', request, response, csp, nonce)
    }
  }

  return applySecurityHeaders(response, csp, nonce)
}

/**
 * Proxy configuration
 *
 * Excludes API routes, Next.js internals, and static public assets.
 */
export const config = {
  matcher: [
    '/((?!api|_next/static|_next/image|favicon.ico|favicon.png|og-image.jpg|pdf.worker.min.mjs).*)',
  ],
}
