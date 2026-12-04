import { env } from '@/lib/config/env'

/**
 * Log levels in order of severity
 */
export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
}

/**
 * Context object for structured logging
 */
export interface LogContext {
  skipSentry?: boolean
  [key: string]: unknown
}

/**
 * Configuration for the Logger service
 */
export interface LoggerConfig {
  environment: 'development' | 'production' | 'test'
  enableConsole: boolean
  enableSentry: boolean
  minLevel: LogLevel
}

/**
 * PII field patterns to sanitize
 */
const PII_PATTERNS = {
  email: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g,
  phone: /\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/g,
  ssn: /\b\d{3}-\d{2}-\d{4}\b/g,
  creditCard: /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g,
}

/**
 * PII field names to sanitize
 * Note: 'url' and 'href' are intentionally excluded so sanitizeUrl() can strip query strings while preserving pathnames.
 */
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
  'userEmail',
  'authorization',
  'userAgent',
  'query',
  'queryString',
]

function sanitizeString(value: string): string {
  let sanitized = value
  for (const pattern of Object.values(PII_PATTERNS)) {
    sanitized = sanitized.replace(pattern, '[REDACTED]')
  }
  return sanitized
}

function sanitizeUrl(value: string): string {
  try {
    const isAbsolute = /^https?:\/\//i.test(value)
    const url = new URL(value, 'http://localhost')
    return isAbsolute ? `${url.origin}${url.pathname}` : url.pathname
  } catch {
    return '[REDACTED]'
  }
}

function findErrorInContext(context?: LogContext): Error | undefined {
  if (!context) return undefined
  for (const value of Object.values(context)) {
    if (value instanceof Error) {
      return value
    }
  }
  return undefined
}

/**
 * Centralized Logger Service
 *
 * Provides structured logging with:
 * - Log level filtering
 * - Recursive PII sanitization (objects, arrays, Error objects, URLs, and log messages)
 * - Environment-aware behavior (console warn/error in production, full console in dev/test, Sentry in prod)
 * - Safe concurrency-isolated performance timing utilities
 */
class LoggerService {
  private config: LoggerConfig
  private timers: Map<string, number> = new Map()
  private timerCounter = 0

  constructor(config?: Partial<LoggerConfig>) {
    const environment = env.NODE_ENV

    this.config = {
      environment,
      enableConsole: environment === 'development' || environment === 'test',
      enableSentry: environment === 'production',
      minLevel: environment === 'production' ? LogLevel.INFO : LogLevel.DEBUG,
      ...config,
    }
  }

  /**
   * Log a debug message
   */
  debug(message: string, context?: LogContext): void {
    this.log(LogLevel.DEBUG, message, context)
  }

  /**
   * Log an info message
   */
  info(message: string, context?: LogContext): void {
    this.log(LogLevel.INFO, message, context)
  }

  /**
   * Log a warning message
   */
  warn(message: string, context?: LogContext): void {
    this.log(LogLevel.WARN, message, context)
  }

  /**
   * Log an error message
   */
  error(message: string, context?: LogContext): void {
    this.log(LogLevel.ERROR, message, context)
  }

  /**
   * Start a performance timer.
   * Uses a unique key per invocation so concurrent operations with the same label do not collide.
   */
  startTimer(label: string): () => void {
    const timerKey = `${label}:${++this.timerCounter}`
    const startTime = performance.now()
    this.timers.set(timerKey, startTime)
    let ended = false

    return () => {
      if (ended) return
      ended = true
      const recordedStart = this.timers.get(timerKey) ?? startTime
      this.timers.delete(timerKey)
      const duration = Math.max(0, Math.round(performance.now() - recordedStart))
      this.logPerformance(label, duration)
    }
  }

  /**
   * Log performance timing
   * Logs slow operations (> 1s) as warnings and sends to Sentry
   */
  logPerformance(operation: string, duration: number): void {
    const context: LogContext = {
      operation,
      duration,
      timestamp: new Date().toISOString(),
    }

    if (duration > 1000) {
      this.warn(`Slow operation: ${operation}`, context)
      void this.sendPerformanceToSentry(operation, duration)
    } else {
      this.debug(`Performance: ${operation}`, context)
    }
  }

  /**
   * Send performance data to Sentry
   */
  private async sendPerformanceToSentry(operation: string, duration: number): Promise<void> {
    if (!this.config.enableSentry) {
      return
    }

    try {
      const Sentry = await import('@sentry/nextjs')

      Sentry.captureMessage(`Slow operation: ${operation}`, {
        level: 'warning',
        extra: {
          operation,
          duration,
          durationSeconds: (duration / 1000).toFixed(2),
          timestamp: new Date().toISOString(),
        },
        tags: {
          environment: this.config.environment,
          operationType: 'performance',
          slow: 'true',
        },
      })
    } catch {
      // Silently fail if Sentry is not available
    }
  }

  /**
   * Core logging method
   */
  private log(level: LogLevel, message: string, context?: LogContext): void {
    if (level < this.config.minLevel) {
      return
    }

    const skipSentry = Boolean(context?.skipSentry)
    const rawError = findErrorInContext(context)
    const logEntry = this.buildLogEntry(level, message, context)

    const shouldLogConsole =
      this.config.enableConsole ||
      (this.config.environment === 'production' && level >= LogLevel.WARN)

    if (shouldLogConsole) {
      this.logToConsole(level, logEntry)
    }

    if (this.config.enableSentry && level >= LogLevel.ERROR && !skipSentry) {
      void this.logToSentry(level, logEntry, rawError)
    }
  }

  /**
   * Build structured log entry
   */
  private buildLogEntry(
    level: LogLevel,
    message: string,
    context?: LogContext
  ): Record<string, unknown> {
    const contextToSanitize: LogContext = context ? { ...context } : {}
    delete contextToSanitize.skipSentry

    const sanitizedContext = this.sanitizePII(contextToSanitize)

    return {
      timestamp: new Date().toISOString(),
      level: LogLevel[level],
      message: sanitizeString(message),
      environment: this.config.environment,
      context: sanitizedContext,
    }
  }

  private sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
    if (typeof value === 'string') {
      return sanitizeString(value)
    }

    if (value instanceof Error) {
      return {
        name: value.name,
        message: sanitizeString(value.message),
        ...(value.stack ? { stack: sanitizeString(value.stack) } : {}),
      }
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeValue(item, seen))
    }

    if (value && typeof value === 'object') {
      if (seen.has(value)) {
        return '[CIRCULAR]'
      }
      return this.sanitizePII(value as LogContext, seen)
    }

    return value
  }

  /**
   * Sanitize PII from context
   */
  private sanitizePII(
    context: LogContext,
    seen: WeakSet<object> = new WeakSet()
  ): LogContext {
    if (seen.has(context)) {
      return {}
    }
    seen.add(context)

    const sanitized: LogContext = {}

    for (const [key, value] of Object.entries(context)) {
      const lowerKey = key.toLowerCase()

      if (PII_FIELD_NAMES.some((piiField) => lowerKey.includes(piiField.toLowerCase()))) {
        sanitized[key] = '[REDACTED]'
        continue
      }

      if (typeof value === 'string' && (lowerKey.includes('url') || lowerKey.includes('href'))) {
        sanitized[key] = sanitizeUrl(value)
        continue
      }

      sanitized[key] = this.sanitizeValue(value, seen)
    }

    return sanitized
  }

  /**
   * Log to console using level-appropriate methods so production removeConsole retains warn/error
   */
  private logToConsole(level: LogLevel, logEntry: Record<string, unknown>): void {
    const colors = {
      [LogLevel.DEBUG]: '\x1b[36m', // Cyan
      [LogLevel.INFO]: '\x1b[32m',  // Green
      [LogLevel.WARN]: '\x1b[33m',  // Yellow
      [LogLevel.ERROR]: '\x1b[31m', // Red
    }
    const reset = '\x1b[0m'

    const color = colors[level]
    const levelName = LogLevel[level]
    const timestamp = logEntry.timestamp
    const message = logEntry.message
    const formatted = `${color}[${timestamp}] [${levelName}]${reset} ${message}`

    if (level === LogLevel.ERROR) {
      console.error(formatted, logEntry.context)
    } else if (level === LogLevel.WARN) {
      console.warn(formatted, logEntry.context)
    } else {
      console.log(formatted, logEntry.context)
    }
  }

  /**
   * Log to Sentry
   */
  private async logToSentry(
    level: LogLevel,
    logEntry: Record<string, unknown>,
    rawError?: Error
  ): Promise<void> {
    try {
      const Sentry = await import('@sentry/nextjs')
      const context = logEntry.context as Record<string, unknown> | undefined

      if (level === LogLevel.ERROR) {
        const errorToCapture = rawError ?? new Error(logEntry.message as string)
        Sentry.captureException(errorToCapture, {
          level: 'error',
          extra: context || {},
          tags: {
            environment: this.config.environment,
          },
        })
      } else if (level === LogLevel.WARN) {
        Sentry.captureMessage(logEntry.message as string, {
          level: 'warning',
          extra: context || {},
          tags: {
            environment: this.config.environment,
          },
        })
      }
    } catch {
      // Silently fail if Sentry is not available
    }
  }
}

export const logger = new LoggerService()

export { LoggerService }
