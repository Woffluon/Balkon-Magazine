import * as Sentry from '@sentry/nextjs'
import { logger } from '@/lib/services/Logger'
import { getUserAgentFamily } from '@/lib/sentry/scrubPII'

/**
 * Global Error Handler
 *
 * Catches unhandled errors and promise rejections at the application level
 * and logs them to the Logger service for monitoring and debugging.
 */
export class GlobalErrorHandler {
  private isInitialized = false

  /**
   * Initialize global error handlers
   * Should be called once when the application starts
   */
  initialize(): void {
    if (this.isInitialized) {
      logger.warn('GlobalErrorHandler already initialized')
      return
    }

    if (typeof window === 'undefined') {
      return
    }

    window.addEventListener('error', this.handleError)
    window.addEventListener('unhandledrejection', this.handleRejection)

    this.isInitialized = true
    logger.info('GlobalErrorHandler initialized')
  }

  /**
   * Clean up global error handlers
   */
  cleanup(): void {
    if (typeof window === 'undefined') {
      return
    }

    window.removeEventListener('error', this.handleError)
    window.removeEventListener('unhandledrejection', this.handleRejection)

    this.isInitialized = false
    logger.info('GlobalErrorHandler cleaned up')
  }

  /**
   * Handle uncaught errors
   */
  private handleError = (event: ErrorEvent): void => {
    const { message, filename, lineno, colno, error } = event
    const resolvedMessage =
      error instanceof Error && error.message
        ? error.message
        : message || 'Unknown uncaught error'

    logger.error(`Uncaught error: ${resolvedMessage}`, {
      skipSentry: Boolean(Sentry.getClient()),
      error: error instanceof Error ? error : undefined,
      filename: this.stripUrlDetails(filename),
      lineno,
      colno,
      stack: error?.stack,
      errorName: error?.name,
      errorMessage: error?.message,
      pathname: window.location.pathname,
      userAgentFamily: getUserAgentFamily(navigator.userAgent),
    })
  }

  /**
   * Handle unhandled promise rejections
   */
  private handleRejection = (event: PromiseRejectionEvent): void => {
    const { reason } = event
    const errorInfo = this.extractErrorInfo(reason)
    const resolvedMessage =
      typeof errorInfo.message === 'string' && errorInfo.message
        ? errorInfo.message
        : 'Unknown rejection'

    logger.error(`Unhandled promise rejection: ${resolvedMessage}`, {
      skipSentry: Boolean(Sentry.getClient()),
      error: reason instanceof Error ? reason : undefined,
      ...errorInfo,
      pathname: window.location.pathname,
      userAgentFamily: getUserAgentFamily(navigator.userAgent),
    })
  }

  /**
   * Extract error information from various error types
   */
  private extractErrorInfo(reason: unknown): Record<string, unknown> {
    if (reason instanceof Error) {
      return {
        message: reason.message,
        name: reason.name,
        stack: reason.stack,
      }
    }

    if (typeof reason === 'string') {
      return {
        message: reason,
      }
    }

    if (reason && typeof reason === 'object') {
      return {
        message: JSON.stringify(reason),
        details: reason,
      }
    }

    return {
      message: 'Unknown error',
      reason: String(reason),
    }
  }

  private stripUrlDetails(value: string): string {
    if (!value) return ''
    try {
      const url = new URL(value, 'http://localhost')
      return url.pathname
    } catch {
      return value
    }
  }
}

export const globalErrorHandler = new GlobalErrorHandler()
