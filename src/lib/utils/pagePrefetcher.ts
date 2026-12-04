import { FLIPBOOK_PRELOAD } from '@/lib/constants/flipbook'

export const MAX_DECODED_CACHE_SIZE = 40

/**
 * In-memory cache of already decoded image URLs to prevent redundant decode operations.
 * Bounded to MAX_DECODED_CACHE_SIZE entries with LRU/FIFO eviction.
 */
export const decodedCache = new Set<string>()

/**
 * Tracks in-flight decode promises by URL to deduplicate concurrent requests for the same image.
 */
const inFlightDecodes = new Map<string, Promise<boolean>>()

/**
 * Adds a URL to decodedCache while refreshing its recency and enforcing MAX_DECODED_CACHE_SIZE.
 */
function addToDecodedCache(url: string): void {
  if (decodedCache.has(url)) {
    decodedCache.delete(url)
  }
  decodedCache.add(url)

  while (decodedCache.size > MAX_DECODED_CACHE_SIZE) {
    const oldest = decodedCache.values().next().value
    if (oldest === undefined) break
    decodedCache.delete(oldest)
  }
}

/**
 * Resets the decoded image cache (primarily for testing and cache invalidation).
 */
export function clearDecodedCache(): void {
  decodedCache.clear()
  inFlightDecodes.clear()
}

/**
 * Checks if client is on Save-Data mode or low power / restricted network.
 * If true, aggressive background prefetching should be skipped.
 */
export function isLowPowerOrSaveData(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } }).connection
  return Boolean(conn?.saveData)
}

/**
 * Pre-decodes an image off the main thread using the browser's native `img.decode()`.
 * Prevents UI micro-stutters (zero-jank) when turning pages in the flipbook.
 *
 * @param url The image URL to decode and cache
 * @returns Promise resolving to true if decoded/cached successfully, false otherwise
 */
export function decodeImage(url: string): Promise<boolean> {
  if (!url || typeof url !== 'string' || url.trim().length === 0) {
    return Promise.resolve(false)
  }

  const cleanUrl = url.trim()
  if (decodedCache.has(cleanUrl)) {
    addToDecodedCache(cleanUrl)
    return Promise.resolve(true)
  }

  // Handle SSR / non-browser environments gracefully
  if (typeof Image === 'undefined') {
    addToDecodedCache(cleanUrl)
    return Promise.resolve(true)
  }

  const existing = inFlightDecodes.get(cleanUrl)
  if (existing) {
    return existing
  }

  const decodePromise = new Promise<boolean>((resolve) => {
    try {
      const img = new Image()
      img.src = cleanUrl

      if ('decode' in img && typeof img.decode === 'function') {
        img
          .decode()
          .then(() => {
            addToDecodedCache(cleanUrl)
            resolve(true)
          })
          .catch(() => {
            resolve(false)
          })
      } else {
        img.onload = () => {
          addToDecodedCache(cleanUrl)
          resolve(true)
        }
        img.onerror = () => {
          resolve(false)
        }
      }
    } catch {
      resolve(false)
    }
  }).finally(() => {
    if (inFlightDecodes.get(cleanUrl) === decodePromise) {
      inFlightDecodes.delete(cleanUrl)
    }
  })

  inFlightDecodes.set(cleanUrl, decodePromise)
  return decodePromise
}

export interface SlidingWindowOptions {
  ahead?: number
  behind?: number
  concurrency?: number
  signal?: AbortSignal
}

/**
 * Prefetches and decodes a sliding window of pages around the active page index.
 * Pages immediately ahead and behind are prioritized to guarantee instant page flips.
 *
 * @param urls Array of all magazine page URLs
 * @param currentPage Current active page index (0-based)
 * @param options Ahead, behind, concurrency, and optional AbortSignal
 * @returns Array of URLs that were prefetched
 */
export async function prefetchSlidingWindow(
  urls: string[],
  currentPage: number,
  options?: SlidingWindowOptions
): Promise<string[]> {
  if (!urls || urls.length === 0 || options?.signal?.aborted) {
    return []
  }

  const ahead = options?.ahead ?? FLIPBOOK_PRELOAD.PAGES_AHEAD
  const behind = options?.behind ?? FLIPBOOK_PRELOAD.PAGES_BEHIND

  const startIndex = Math.max(0, currentPage - behind)
  const endIndex = Math.min(urls.length - 1, currentPage + ahead)

  // Prioritize current page, then pages ahead, then pages behind
  const priorityIndices: number[] = []

  if (currentPage >= 0 && currentPage < urls.length) {
    priorityIndices.push(currentPage)
  }

  for (let i = 1; i <= ahead; i++) {
    const idx = currentPage + i
    if (idx <= endIndex && idx >= startIndex) {
      priorityIndices.push(idx)
    }
  }

  for (let i = 1; i <= behind; i++) {
    const idx = currentPage - i
    if (idx >= startIndex && idx <= endIndex) {
      priorityIndices.push(idx)
    }
  }

  const targetUrls = priorityIndices
    .map((idx) => urls[idx])
    .filter((url): url is string => Boolean(url))

  if (targetUrls.length === 0) {
    return []
  }

  const rawConcurrency = options?.concurrency ?? FLIPBOOK_PRELOAD.DECODE_CONCURRENCY
  const normalizedConcurrency = Number.isFinite(rawConcurrency)
    ? Math.floor(rawConcurrency)
    : FLIPBOOK_PRELOAD.DECODE_CONCURRENCY
  const workerCount = Math.max(1, Math.min(targetUrls.length, normalizedConcurrency))

  let nextIndex = 0
  const started = new Array<boolean>(targetUrls.length).fill(false)
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < targetUrls.length) {
      if (options?.signal?.aborted) return
      const idx = nextIndex++
      started[idx] = true
      await decodeImage(targetUrls[idx])
    }
  })

  await Promise.all(workers)

  return targetUrls.filter((_, idx) => started[idx])
}

/**
 * Passively prefetches all remaining magazine pages during browser idle periods
 * via requestIdleCallback (with setTimeout fallback), decoding at most one image
 * per idle slice and chaining via `.finally`.
 *
 * @param urls All magazine page URLs
 * @param startPage Initial page index to start prefetching outward from (defaults to 0)
 * @returns A cancellation function to stop idle prefetching
 */
export function idlePrefetchAllPages(urls: string[], startPage = 0): () => void {
  if (!urls || urls.length === 0 || isLowPowerOrSaveData()) {
    return () => {}
  }

  let isCancelled = false
  let idleHandle: number | ReturnType<typeof setTimeout> | null = null

  // Order remaining pages starting from startPage onwards, then wrap around
  const pendingIndices: number[] = []
  const safeStart = Math.max(0, Math.min(urls.length - 1, startPage))

  for (let i = safeStart; i < urls.length; i++) {
    pendingIndices.push(i)
  }
  for (let i = 0; i < safeStart; i++) {
    pendingIndices.push(i)
  }

  const processSingleIdleDecode = () => {
    if (isCancelled || pendingIndices.length === 0) return

    let nextUrl: string | undefined
    while (pendingIndices.length > 0) {
      const idx = pendingIndices.shift()
      if (idx !== undefined) {
        const candidate = urls[idx]
        if (candidate && !decodedCache.has(candidate)) {
          nextUrl = candidate
          break
        }
      }
    }

    if (!nextUrl) return

    void decodeImage(nextUrl).finally(() => {
      if (!isCancelled && pendingIndices.length > 0) {
        scheduleNext()
      }
    })
  }

  const scheduleNext = () => {
    if (isCancelled || pendingIndices.length === 0) return

    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      idleHandle = (
        window as unknown as {
          requestIdleCallback: (
            cb: (deadline: { timeRemaining: () => number; didTimeout: boolean }) => void,
            opts?: { timeout: number }
          ) => number
        }
      ).requestIdleCallback(
        () => {
          processSingleIdleDecode()
        },
        { timeout: 2000 }
      )
    } else {
      idleHandle = setTimeout(() => {
        processSingleIdleDecode()
      }, 50)
    }
  }

  scheduleNext()

  return () => {
    isCancelled = true
    if (idleHandle !== null) {
      if (
        typeof window !== 'undefined' &&
        'cancelIdleCallback' in window &&
        typeof idleHandle === 'number'
      ) {
        ;(window as unknown as { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(idleHandle)
      } else {
        clearTimeout(idleHandle)
      }
    }
  }
}
