import * as Sentry from '@sentry/nextjs'
import { env } from '@/lib/config/env'
import { sanitizeSentryEvent } from '@/lib/sentry/scrubPII'

if (env.NODE_ENV === 'production') {
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: env.NODE_ENV,
    tracesSampleRate: 0.1,
    debug: false,
    replaysOnErrorSampleRate: 0,
    replaysSessionSampleRate: 0,
    beforeSend(event) {
      sanitizeSentryEvent(event, {
        runtime: 'client',
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      })

      if (typeof window !== 'undefined' && window.sessionStorage) {
        try {
          let sessionId = window.sessionStorage.getItem('sentry_session_id')
          if (!sessionId) {
            sessionId = `session_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`
            window.sessionStorage.setItem('sentry_session_id', sessionId)
          }
          event.tags = event.tags || {}
          event.tags.sessionId = sessionId
        } catch {
          // Ignore errors accessing sessionStorage
        }
      }

      return event
    },
    ignoreErrors: [
      'top.GLOBALS',
      'originalCreateNotification',
      'canvas.contentDocument',
      'MyApp_RemoveAllHighlights',
      'NetworkError',
      'Network request failed',
      'AbortError',
      'The operation was aborted',
      'ResizeObserver loop limit exceeded',
      'ResizeObserver loop completed with undelivered notifications',
    ],
  })
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart
