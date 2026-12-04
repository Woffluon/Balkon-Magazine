import * as Sentry from '@sentry/nextjs'
import { env } from './src/lib/config/env'
import { sanitizeSentryEvent } from './src/lib/sentry/scrubPII'

if (env.NODE_ENV === 'production') {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: env.NODE_ENV,
    tracesSampleRate: 0.1,
    debug: false,
    beforeSend(event) {
      return sanitizeSentryEvent(event, { runtime: 'server' })
    },
    ignoreErrors: [
      'NetworkError',
      'Network request failed',
      'AbortError',
      'The operation was aborted',
      'ECONNRESET',
      'ETIMEDOUT',
      'ENOTFOUND',
      'NEXT_NOT_FOUND',
      'NEXT_REDIRECT',
    ],
  })
}
