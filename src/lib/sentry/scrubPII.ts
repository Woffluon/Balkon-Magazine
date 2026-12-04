import type { ErrorEvent } from '@sentry/nextjs'

const PII_FIELD_NAMES = [
  'password',
  'token',
  'secret',
  'apiKey',
  'api_key',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'creditCard',
  'credit_card',
  'ssn',
  'socialSecurity',
  'social_security',
  'email',
  'phone',
  'phoneNumber',
  'phone_number',
  'authorization',
] as const

const SENSITIVE_QUERY_PARAMS = [
  'token',
  'password',
  'secret',
  'api_key',
  'apiKey',
  'access_token',
  'accessToken',
  'refresh_token',
  'refreshToken',
] as const

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'cookie',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
])

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g

function scrubString(value: string): string {
  return value.replace(EMAIL_PATTERN, '[REDACTED_EMAIL]')
}

function isPiiKey(key: string): boolean {
  const lowerKey = key.toLowerCase()
  return PII_FIELD_NAMES.some((piiField) => lowerKey.includes(piiField.toLowerCase()))
}

function scrubValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return scrubString(value)
  }

  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item, seen))
  }

  if (value && typeof value === 'object') {
    if (seen.has(value)) {
      return '[CIRCULAR]'
    }
    return scrubPII(value as Record<string, unknown>, seen)
  }

  return value
}

export function scrubPII(
  obj: Record<string, unknown>,
  seen: WeakSet<object> = new WeakSet()
): Record<string, unknown> {
  if (seen.has(obj)) {
    return {}
  }
  seen.add(obj)

  const scrubbed: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(obj)) {
    if (isPiiKey(key)) {
      scrubbed[key] = '[REDACTED]'
      continue
    }

    scrubbed[key] = scrubValue(value, seen)
  }

  return scrubbed
}

export function getUserAgentFamily(userAgent: unknown): string {
  if (typeof userAgent !== 'string' || userAgent.trim().length === 0) {
    return 'unknown'
  }
  const normalized = userAgent.toLowerCase()
  if (normalized.includes('iphone') || normalized.includes('android mobile')) {
    return 'mobile'
  }
  if (normalized.includes('ipad') || normalized.includes('tablet') || normalized.includes('android')) {
    return 'tablet'
  }
  return 'desktop'
}

function safeExtractPathname(rawUrl: string): string {
  try {
    return new URL(rawUrl, 'http://localhost').pathname
  } catch {
    return '[REDACTED]'
  }
}

function sanitizeQueryString(queryString: string): string {
  try {
    const params = new URLSearchParams(queryString)
    for (const param of SENSITIVE_QUERY_PARAMS) {
      if (params.has(param)) {
        params.set(param, '[REDACTED]')
      }
    }
    for (const [key, val] of params.entries()) {
      const scrubbed = scrubString(val)
      if (scrubbed !== val) {
        params.set(key, scrubbed)
      }
    }
    return params.toString()
  } catch {
    return '[REDACTED]'
  }
}

export interface SanitizeSentryOptions {
  runtime: 'client' | 'server' | 'edge'
  userAgent?: unknown
}

export function sanitizeSentryEvent<T extends ErrorEvent>(
  event: T,
  options: SanitizeSentryOptions
): T {
  if (typeof event.message === 'string') {
    event.message = scrubString(event.message)
  }

  if (event.exception?.values) {
    event.exception.values = event.exception.values.map((ex) => {
      if (typeof ex.value === 'string') {
        return { ...ex, value: scrubString(ex.value) }
      }
      return ex
    })
  }

  if (event.request) {
    delete event.request.cookies

    if (event.request.headers) {
      for (const headerKey of Object.keys(event.request.headers)) {
        if (SENSITIVE_HEADERS.has(headerKey.toLowerCase())) {
          event.request.headers[headerKey] = '[REDACTED]'
        }
      }
    }

    if (typeof event.request.query_string === 'string') {
      event.request.query_string = sanitizeQueryString(event.request.query_string)
    } else if (event.request.query_string && typeof event.request.query_string === 'object') {
      event.request.query_string = scrubPII(
        event.request.query_string as Record<string, unknown>
      ) as Record<string, string>
    }

    if (event.request.url) {
      const pathname = safeExtractPathname(event.request.url)
      event.contexts = event.contexts || {}

      if (options.runtime === 'client') {
        event.contexts.browser = {
          pathname,
          userAgentFamily: getUserAgentFamily(options.userAgent),
        }
      } else {
        event.contexts.request = {
          pathname,
          method: event.request.method,
          userAgentFamily: getUserAgentFamily(
            options.userAgent ?? event.request.headers?.['user-agent']
          ),
        }
      }
    }
  }

  if (event.tags) {
    event.tags = scrubPII(event.tags as Record<string, unknown>) as T['tags']
  }

  if (event.extra) {
    event.extra = scrubPII(event.extra as Record<string, unknown>)
  }

  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((breadcrumb) => ({
      ...breadcrumb,
      message:
        typeof breadcrumb.message === 'string'
          ? scrubString(breadcrumb.message)
          : breadcrumb.message,
      data: breadcrumb.data
        ? scrubPII(breadcrumb.data as Record<string, unknown>)
        : breadcrumb.data,
    }))
  }

  return event
}
