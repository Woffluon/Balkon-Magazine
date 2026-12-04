/**
 * Rate Limiting Service
 *
 * Provides in-memory rate limiting for login attempts, uploads, password changes,
 * view tracking, and telemetry endpoints.
 * Implements atomic check-and-consume, bounded store eviction, and automatic cleanup.
 */

interface RateLimitConfig {
  maxAttempts: number
  windowMs: number // milliseconds
}

interface RateLimitEntry {
  attempts: number
  resetTime: number // Unix timestamp
}

type RateLimitStore = Map<string, RateLimitEntry>

/**
 * Rate limiter class that tracks attempts and enforces limits
 */
export class RateLimiter {
  private readonly MAX_STORE_SIZE = 10_000

  private loginAttempts: RateLimitStore = new Map()
  private uploadAttempts: RateLimitStore = new Map()
  private fileUploadAttempts: RateLimitStore = new Map()
  private passwordChangeAttempts: RateLimitStore = new Map()
  private viewTrackingAttempts: RateLimitStore = new Map()
  private vitalsAttempts: RateLimitStore = new Map()
  private engagementAttempts: RateLimitStore = new Map()

  // Configuration
  private readonly LOGIN_CONFIG: RateLimitConfig = {
    maxAttempts: 5,
    windowMs: 15 * 60 * 1000, // 15 minutes
  }

  private readonly UPLOAD_CONFIG: RateLimitConfig = {
    maxAttempts: 10,
    windowMs: 60 * 60 * 1000, // 1 hour
  }

  private readonly FILE_UPLOAD_CONFIG: RateLimitConfig = {
    maxAttempts: 1000,
    windowMs: 60 * 60 * 1000, // 1 hour (supports full 500-page magazine uploads + retries)
  }

  private readonly PASSWORD_CHANGE_CONFIG: RateLimitConfig = {
    maxAttempts: 5,
    windowMs: 15 * 60 * 1000, // 15 minutes
  }

  private readonly VIEW_TRACKING_CONFIG: RateLimitConfig = {
    maxAttempts: 60,
    windowMs: 5 * 60 * 1000, // 5 minutes
  }

  private readonly VITALS_CONFIG: RateLimitConfig = {
    maxAttempts: 60,
    windowMs: 5 * 60 * 1000, // 5 minutes
  }

  private readonly ENGAGEMENT_CONFIG: RateLimitConfig = {
    maxAttempts: 60,
    windowMs: 5 * 60 * 1000, // 5 minutes
  }

  // Cleanup interval (run every 5 minutes)
  private cleanupInterval: NodeJS.Timeout | null = null

  constructor() {
    this.startCleanup()
  }

  /**
   * Atomically check login rate limit and consume one attempt if allowed.
   */
  checkAndConsumeLogin(ip: string): boolean {
    return this.checkAndConsume(ip, this.loginAttempts, this.LOGIN_CONFIG)
  }

  /**
   * Atomically check magazine creation/upload limit and consume one attempt if allowed.
   */
  checkAndConsumeUpload(userId: string): boolean {
    return this.checkAndConsume(userId, this.uploadAttempts, this.UPLOAD_CONFIG)
  }

  /**
   * Atomically check individual file upload limit and consume one attempt if allowed.
   */
  checkAndConsumeFileUpload(userId: string): boolean {
    return this.checkAndConsume(userId, this.fileUploadAttempts, this.FILE_UPLOAD_CONFIG)
  }

  /**
   * Atomically check password change limit and consume one attempt if allowed.
   */
  checkAndConsumePasswordChange(userId: string): boolean {
    return this.checkAndConsume(userId, this.passwordChangeAttempts, this.PASSWORD_CHANGE_CONFIG)
  }

  /**
   * Atomically check view tracking limit and consume one attempt if allowed.
   */
  checkAndConsumeViewTracking(key: string): boolean {
    return this.checkAndConsume(key, this.viewTrackingAttempts, this.VIEW_TRACKING_CONFIG)
  }

  /**
   * Atomically check Web Vitals telemetry limit and consume one attempt if allowed.
   */
  checkAndConsumeVitals(key: string): boolean {
    return this.checkAndConsume(key, this.vitalsAttempts, this.VITALS_CONFIG)
  }

  /**
   * Atomically check page engagement telemetry limit and consume one attempt if allowed.
   */
  checkAndConsumeEngagement(key: string): boolean {
    return this.checkAndConsume(key, this.engagementAttempts, this.ENGAGEMENT_CONFIG)
  }

  /**
   * Check if login attempts from an IP address have exceeded the limit
   */
  checkLoginLimit(ip: string): boolean {
    return this.checkLimit(ip, this.loginAttempts, this.LOGIN_CONFIG)
  }

  /**
   * Record a failed login attempt for an IP address
   */
  recordLoginAttempt(ip: string): void {
    this.recordAttempt(ip, this.loginAttempts, this.LOGIN_CONFIG)
  }

  /**
   * Reset login attempts for an IP address (e.g., after successful login)
   */
  resetLoginAttempts(ip: string): void {
    this.loginAttempts.delete(ip)
  }

  /**
   * Check if upload attempts from a user have exceeded the limit
   */
  checkUploadLimit(userId: string): boolean {
    return this.checkLimit(userId, this.uploadAttempts, this.UPLOAD_CONFIG)
  }

  /**
   * Record an upload attempt for a user
   */
  recordUploadAttempt(userId: string): void {
    this.recordAttempt(userId, this.uploadAttempts, this.UPLOAD_CONFIG)
  }

  /**
   * Reset upload attempts for a user
   */
  resetUploadAttempts(userId: string): void {
    this.uploadAttempts.delete(userId)
  }

  checkPasswordChangeLimit(userId: string): boolean {
    return this.checkLimit(userId, this.passwordChangeAttempts, this.PASSWORD_CHANGE_CONFIG)
  }

  recordPasswordChangeAttempt(userId: string): void {
    this.recordAttempt(userId, this.passwordChangeAttempts, this.PASSWORD_CHANGE_CONFIG)
  }

  resetPasswordChangeAttempts(userId: string): void {
    this.passwordChangeAttempts.delete(userId)
  }

  getPasswordChangeResetTime(userId: string): number | null {
    return this.getResetTime(userId, this.passwordChangeAttempts)
  }

  checkViewTrackingLimit(key: string): boolean {
    return this.checkLimit(key, this.viewTrackingAttempts, this.VIEW_TRACKING_CONFIG)
  }

  recordViewTrackingAttempt(key: string): void {
    this.recordAttempt(key, this.viewTrackingAttempts, this.VIEW_TRACKING_CONFIG)
  }

  private evictIfNeeded(store: RateLimitStore, now: number): void {
    if (store.size < this.MAX_STORE_SIZE) {
      return
    }

    for (const [existingKey, existingEntry] of store) {
      if (now >= existingEntry.resetTime) {
        store.delete(existingKey)
      }
    }

    while (store.size >= this.MAX_STORE_SIZE) {
      const oldestKey = store.keys().next().value
      if (oldestKey === undefined) break
      store.delete(oldestKey)
    }
  }

  /**
   * Atomically check limit and consume an attempt if under limit
   */
  private checkAndConsume(
    key: string,
    store: RateLimitStore,
    config: RateLimitConfig
  ): boolean {
    const now = Date.now()
    const entry = store.get(key)

    if (!entry || now >= entry.resetTime) {
      store.delete(key)
      this.evictIfNeeded(store, now)
      store.set(key, {
        attempts: 1,
        resetTime: now + config.windowMs,
      })
      return true
    }

    if (entry.attempts >= config.maxAttempts) {
      return false
    }

    entry.attempts++
    return true
  }

  /**
   * Generic method to check if a key has exceeded the limit
   */
  private checkLimit(
    key: string,
    store: RateLimitStore,
    config: RateLimitConfig
  ): boolean {
    const now = Date.now()
    const entry = store.get(key)

    if (!entry) {
      return true
    }

    if (now >= entry.resetTime) {
      store.delete(key)
      return true
    }

    return entry.attempts < config.maxAttempts
  }

  /**
   * Generic method to record an attempt
   */
  private recordAttempt(
    key: string,
    store: RateLimitStore,
    config: RateLimitConfig
  ): void {
    const now = Date.now()
    const entry = store.get(key)

    if (!entry || now >= entry.resetTime) {
      store.delete(key)
      this.evictIfNeeded(store, now)
      store.set(key, {
        attempts: 1,
        resetTime: now + config.windowMs,
      })
    } else {
      entry.attempts++
    }
  }

  private getResetTime(key: string, store: RateLimitStore): number | null {
    const entry = store.get(key)
    if (!entry) return null
    const remaining = entry.resetTime - Date.now()
    return remaining > 0 ? remaining : null
  }

  /**
   * Start automatic cleanup of expired entries
   */
  private startCleanup(): void {
    this.cleanupInterval = setInterval(() => {
      this.cleanup()
    }, 5 * 60 * 1000)

    if (typeof this.cleanupInterval.unref === 'function') {
      this.cleanupInterval.unref()
    }

    if (typeof process !== 'undefined') {
      process.once('beforeExit', () => {
        this.stopCleanup()
      })
    }
  }

  /**
   * Stop automatic cleanup
   */
  private stopCleanup(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval)
      this.cleanupInterval = null
    }
  }

  /**
   * Clean up expired entries from all stores
   */
  private cleanup(): void {
    const now = Date.now()
    const stores = [
      this.loginAttempts,
      this.uploadAttempts,
      this.fileUploadAttempts,
      this.passwordChangeAttempts,
      this.viewTrackingAttempts,
      this.vitalsAttempts,
      this.engagementAttempts,
    ]

    for (const store of stores) {
      for (const [key, entry] of store) {
        if (now >= entry.resetTime) {
          store.delete(key)
        }
      }
    }
  }

  /**
   * Get remaining attempts for a key (useful for debugging/testing)
   */
  getRemainingLoginAttempts(ip: string): number {
    const entry = this.loginAttempts.get(ip)
    if (!entry || Date.now() >= entry.resetTime) {
      return this.LOGIN_CONFIG.maxAttempts
    }
    return Math.max(0, this.LOGIN_CONFIG.maxAttempts - entry.attempts)
  }

  /**
   * Get remaining upload attempts for a user (useful for debugging/testing)
   */
  getRemainingUploadAttempts(userId: string): number {
    const entry = this.uploadAttempts.get(userId)
    if (!entry || Date.now() >= entry.resetTime) {
      return this.UPLOAD_CONFIG.maxAttempts
    }
    return Math.max(0, this.UPLOAD_CONFIG.maxAttempts - entry.attempts)
  }

  /**
   * Get time until reset for login attempts (in milliseconds)
   */
  getLoginResetTime(ip: string): number | null {
    return this.getResetTime(ip, this.loginAttempts)
  }

  /**
   * Get time until reset for upload attempts (in milliseconds)
   */
  getUploadResetTime(userId: string): number | null {
    return this.getResetTime(userId, this.uploadAttempts)
  }

  /**
   * Get time until reset for file upload attempts (in milliseconds)
   */
  getFileUploadResetTime(userId: string): number | null {
    return this.getResetTime(userId, this.fileUploadAttempts)
  }
}

// Export singleton instance
export const rateLimiter = new RateLimiter()
