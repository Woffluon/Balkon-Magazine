import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { ErrorEvent } from '@sentry/nextjs'
import { AppError, DatabaseError } from '@/lib/errors/AppError'
import { LoggerService, LogLevel } from '@/lib/services/Logger'
import { sanitizeSentryEvent } from '@/lib/sentry/scrubPII'

describe('AppError', () => {
  const originalCaptureStackTrace = Error.captureStackTrace

  afterEach(() => {
    Error.captureStackTrace = originalCaptureStackTrace
  })

  it('constructs cleanly when Error.captureStackTrace is undefined', () => {
    // Simulate runtimes (e.g., Firefox / non-V8 engines) without V8's captureStackTrace
    ;(Error as { captureStackTrace?: typeof Error.captureStackTrace }).captureStackTrace =
      undefined

    const err = new AppError(
      'Something went wrong',
      'TEST_ERROR',
      422,
      'Kullanıcı mesajı',
      true,
      { field: 'issue' }
    )

    assert.ok(err instanceof Error)
    assert.ok(err instanceof AppError)
    assert.equal(err.name, 'AppError')
    assert.equal(err.message, 'Something went wrong')
    assert.equal(err.code, 'TEST_ERROR')
    assert.equal(err.statusCode, 422)
    assert.equal(err.userMessage, 'Kullanıcı mesajı')
    assert.equal(err.isRetryable, true)
    assert.deepEqual(err.details, { field: 'issue' })

    const dbErr = new DatabaseError('Query failed', 'select', 'magazines')
    assert.ok(dbErr instanceof AppError)
    assert.equal(dbErr.name, 'DatabaseError')
    assert.equal(dbErr.operation, 'select')
    assert.equal(dbErr.table, 'magazines')
  })
})

describe('LoggerService', () => {
  const originalConsoleLog = console.log
  const originalConsoleWarn = console.warn
  const originalConsoleError = console.error

  afterEach(() => {
    console.log = originalConsoleLog
    console.warn = originalConsoleWarn
    console.error = originalConsoleError
  })

  it('scrubs PII inside arrays and nested structures while keeping origin+path on url fields', () => {
    const capturedContexts: Array<Record<string, unknown>> = []
    const capturedMessages: string[] = []

    console.log = (message?: unknown, context?: unknown) => {
      capturedMessages.push(String(message))
      capturedContexts.push((context ?? {}) as Record<string, unknown>)
    }

    const logger = new LoggerService({
      environment: 'test',
      enableConsole: true,
      enableSentry: false,
      minLevel: LogLevel.DEBUG,
    })

    logger.info('Failed notifying admin@example.com', {
      url: 'https://balkon.example.com/admin/magazines?token=secret&email=user@example.com#section',
      href: '/admin/analytics?access_token=abc123',
      recipients: [
        'first@example.com',
        'non-pii-value',
        ['nested-array@example.com'],
        { note: 'Contact backup@example.com', email: 'hidden@example.com' },
      ],
      password: 'super-secret-password',
    })

    assert.equal(capturedMessages.length, 1)
    assert.ok(capturedMessages[0].includes('[REDACTED]'))
    assert.ok(!capturedMessages[0].includes('admin@example.com'))

    const ctx = capturedContexts[0]
    assert.equal(ctx.url, 'https://balkon.example.com/admin/magazines')
    assert.equal(ctx.href, '/admin/analytics')
    assert.equal(ctx.password, '[REDACTED]')
    assert.deepEqual(ctx.recipients, [
      '[REDACTED]',
      'non-pii-value',
      ['[REDACTED]'],
      { note: 'Contact [REDACTED]', email: '[REDACTED]' },
    ])
  })

  it('logs WARN and ERROR to console.warn and console.error in production while suppressing INFO', () => {
    const calls: Array<{ method: 'log' | 'warn' | 'error'; msg: string }> = []

    console.log = (message?: unknown) => {
      calls.push({ method: 'log', msg: String(message) })
    }
    console.warn = (message?: unknown) => {
      calls.push({ method: 'warn', msg: String(message) })
    }
    console.error = (message?: unknown) => {
      calls.push({ method: 'error', msg: String(message) })
    }

    const prodLogger = new LoggerService({
      environment: 'production',
      enableConsole: false,
      enableSentry: false,
      minLevel: LogLevel.INFO,
    })

    prodLogger.info('Routine info event')
    prodLogger.warn('Slow query warning')
    prodLogger.error('Critical storage failure')

    assert.equal(calls.length, 2)
    assert.equal(calls[0].method, 'warn')
    assert.ok(calls[0].msg.includes('[WARN]'))
    assert.ok(calls[0].msg.includes('Slow query warning'))

    assert.equal(calls[1].method, 'error')
    assert.ok(calls[1].msg.includes('[ERROR]'))
    assert.ok(calls[1].msg.includes('Critical storage failure'))
  })
})

describe('sanitizeSentryEvent', () => {
  it('handles relative URLs such as /admin without throwing and extracts pathname', () => {
    const clientEvent: ErrorEvent = {
      type: undefined,
      message: 'Failed request for editor@example.com',
      request: {
        url: '/admin?token=topsecret&email=editor@example.com',
        method: 'POST',
        headers: {
          authorization: 'Bearer abc',
          'x-api-key': 'key-123',
          'user-agent': 'Mozilla/5.0',
        },
        cookies: { session: 'secret-cookie' },
        query_string: 'token=topsecret&user=editor@example.com&page=2',
      },
    }

    const sanitizedClient = sanitizeSentryEvent(clientEvent, {
      runtime: 'client',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    })

    assert.equal(sanitizedClient.message, 'Failed request for [REDACTED_EMAIL]')
    assert.equal(sanitizedClient.contexts?.browser?.pathname, '/admin')
    assert.equal(sanitizedClient.contexts?.browser?.userAgentFamily, 'mobile')
    assert.equal(sanitizedClient.request?.cookies, undefined)
    assert.equal(sanitizedClient.request?.headers?.authorization, '[REDACTED]')
    assert.equal(sanitizedClient.request?.headers?.['x-api-key'], '[REDACTED]')
    assert.ok(!String(sanitizedClient.request?.query_string).includes('topsecret'))
    assert.ok(!String(sanitizedClient.request?.query_string).includes('editor@example.com'))

    const serverEvent: ErrorEvent = {
      type: undefined,
      request: {
        url: '/admin/analytics',
        method: 'GET',
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        },
      },
    }

    const sanitizedServer = sanitizeSentryEvent(serverEvent, {
      runtime: 'server',
    })
    assert.equal(sanitizedServer.contexts?.request?.pathname, '/admin/analytics')
    assert.equal(sanitizedServer.contexts?.request?.method, 'GET')
    assert.equal(sanitizedServer.contexts?.request?.userAgentFamily, 'desktop')
  })

  it('scrubs PII inside nested arrays in extra and breadcrumbs', () => {
    const event: ErrorEvent = {
      type: undefined,
      extra: {
        recipients: [
          'one@example.com',
          ['two@example.com', { email: 'three@example.com', text: 'Reach four@example.com' }],
        ],
      },
      breadcrumbs: [
        {
          message: 'Invited five@example.com',
          data: {
            nestedList: ['six@example.com', { phoneNumber: '555-0100' }],
          },
        },
      ],
    }

    const sanitized = sanitizeSentryEvent(event, { runtime: 'server' })

    assert.deepEqual(sanitized.extra?.recipients, [
      '[REDACTED_EMAIL]',
      [
        '[REDACTED_EMAIL]',
        { email: '[REDACTED]', text: 'Reach [REDACTED_EMAIL]' },
      ],
    ])
    assert.equal(sanitized.breadcrumbs?.[0]?.message, 'Invited [REDACTED_EMAIL]')
    assert.deepEqual(sanitized.breadcrumbs?.[0]?.data?.nestedList, [
      '[REDACTED_EMAIL]',
      { phoneNumber: '[REDACTED]' },
    ])
  })
})
