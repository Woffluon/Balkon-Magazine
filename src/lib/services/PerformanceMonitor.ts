/**
 * PerformanceMonitor - Tracks operation timing and logs slow operations
 *
 * Requirements: 9.1, 9.2, 9.5
 */

import { logger } from './Logger'

export interface OperationMetrics {
  label: string
  startTime: number
  endTime?: number
  duration?: number
}

interface ActiveTimerEntry {
  label: string
  startTime: number
}

export class PerformanceMonitor {
  private metrics: Map<string, ActiveTimerEntry> = new Map()
  private readonly slowOperationThreshold: number
  private timerCounter = 0

  constructor(slowOperationThreshold: number = 1000) {
    this.slowOperationThreshold = slowOperationThreshold
  }

  /**
   * Start timing an operation and return a unique timer ID.
   */
  start(label: string): string {
    const timerId = `${label}:${++this.timerCounter}`
    this.metrics.set(timerId, {
      label,
      startTime: performance.now(),
    })
    return timerId
  }

  /**
   * End timing an operation (by timer ID or fallback label) and log if slow.
   */
  end(timerIdOrLabel: string): number {
    let entryKey = timerIdOrLabel
    let entry = this.metrics.get(entryKey)

    if (!entry) {
      // Fallback lookup by label for backward compatibility with callers passing raw label
      for (const [key, candidate] of this.metrics.entries()) {
        if (candidate.label === timerIdOrLabel) {
          entryKey = key
          entry = candidate
          break
        }
      }
    }

    if (!entry) {
      logger.warn(`PerformanceMonitor: No start time found for "${timerIdOrLabel}"`)
      return 0
    }

    const duration = Math.max(0, Math.round(performance.now() - entry.startTime))
    this.metrics.delete(entryKey)

    if (duration > this.slowOperationThreshold) {
      logger.warn(`[SLOW OPERATION] ${entry.label} took ${duration}ms`, {
        operation: entry.label,
        duration,
        threshold: this.slowOperationThreshold,
      })
    }

    return duration
  }

  /**
   * Measure an async operation and log timing
   */
  async measure<T>(
    label: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const timerId = this.start(label)

    try {
      const result = await operation()
      const duration = this.end(timerId)

      logger.debug(`Performance: ${label}: ${duration}ms (success)`)

      return result
    } catch (error) {
      const duration = this.end(timerId)

      logger.error(`[PERFORMANCE] ${label}: ${duration}ms (failed)`, {
        operation: label,
        duration,
        error: error instanceof Error ? error.message : String(error),
      })

      throw error
    }
  }

  /**
   * Measure a synchronous operation and log timing
   */
  measureSync<T>(label: string, operation: () => T): T {
    const timerId = this.start(label)

    try {
      const result = operation()
      const duration = this.end(timerId)

      logger.debug(`Performance: ${label}: ${duration}ms (success)`)

      return result
    } catch (error) {
      const duration = this.end(timerId)

      logger.error(`[PERFORMANCE] ${label}: ${duration}ms (failed)`, {
        operation: label,
        duration,
        error: error instanceof Error ? error.message : String(error),
      })

      throw error
    }
  }

  /**
   * Get all active metrics (operations that have started but not ended)
   */
  getActiveMetrics(): OperationMetrics[] {
    const now = performance.now()
    return Array.from(this.metrics.values()).map(({ label, startTime }) => ({
      label,
      startTime,
      duration: Math.max(0, Math.round(now - startTime)),
    }))
  }

  /**
   * Clear all metrics
   */
  clear(): void {
    this.metrics.clear()
  }
}

export const performanceMonitor = new PerformanceMonitor()
