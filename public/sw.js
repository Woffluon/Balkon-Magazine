const CACHE_NAME = 'balkon-cache-v2'
const STATIC_ASSETS = [
  '/',
  '/offline.html',
  '/favicon.png',
  '/pdf.worker.min.mjs'
]

const IMAGE_CACHE_NAME = 'balkon-images-cache'
const MAX_IMAGE_ENTRIES = 120

// Install event - Cache offline fallback and critical static resources
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[Service Worker] Pre-caching static assets')
      return cache.addAll(STATIC_ASSETS)
    }).then(() => self.skipWaiting())
  )
})

// Activate event - Clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME && cacheName !== IMAGE_CACHE_NAME) {
            console.log('[Service Worker] Deleting old cache:', cacheName)
            return caches.delete(cacheName)
          }
        })
      )
    }).then(() => self.clients.claim())
  )
})

// Sequential entry-count eviction helper for Image cache
async function limitImageCacheEntries(cacheName, maxEntries) {
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  if (keys.length <= maxEntries) return

  const excessCount = keys.length - maxEntries
  for (let i = 0; i < excessCount; i++) {
    await cache.delete(keys[i])
  }
}

// Fetch event handler
self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)

  // Skip non-GET requests and browser extensions (e.g. chrome-extension://)
  if (request.method !== 'GET' || !url.protocol.startsWith('http')) {
    return
  }

  // Bypass /admin and /api routes completely (never cache)
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/admin') || url.pathname.startsWith('/api'))
  ) {
    return
  }

  // 1. Navigation request (HTML pages) -> Network-first with offline fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Keep a copy of successful page responses for offline reading
          if (response.ok) {
            const responseClone = response.clone()
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone)
            })
          }
          return response
        })
        .catch(() => {
          // Try loading from cache
          return caches.match(request).then((cachedResponse) => {
            if (cachedResponse) {
              return cachedResponse
            }
            // Return fallback page if cache is empty
            return caches.match('/offline.html')
          })
        })
    )
    return
  }

  // 2. Images -> Stale-while-revalidate with MAX_IMAGE_ENTRIES limit
  if (request.destination === 'image' || url.pathname.match(/\.(png|jpg|jpeg|gif|webp|avif|svg)$/)) {
    event.respondWith(
      caches.open(IMAGE_CACHE_NAME).then(async (cache) => {
        const cachedResponse = await cache.match(request)

        const fetchPromise = fetch(request)
          .then((networkResponse) => {
            if (networkResponse.ok) {
              cache.put(request, networkResponse.clone())
              limitImageCacheEntries(IMAGE_CACHE_NAME, MAX_IMAGE_ENTRIES)
            }
            return networkResponse
          })
          .catch(() => {
            return cachedResponse || new Response(null, { status: 504 })
          })

        return cachedResponse || fetchPromise
      })
    )
    return
  }

  // 3. Static Assets (JS, CSS, Web Workers, Fonts) -> Cache-first
  if (
    request.destination === 'script' ||
    request.destination === 'style' ||
    request.destination === 'font' ||
    url.pathname.endsWith('.mjs') ||
    url.pathname.includes('/chunks/') ||
    url.pathname.includes('/_next/static/')
  ) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse
        }
        return fetch(request).then((networkResponse) => {
          if (networkResponse.status === 200) {
            const responseClone = networkResponse.clone()
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone)
            })
          }
          return networkResponse
        })
      })
    )
    return
  }

  // 4. Default: Network-first
  event.respondWith(
    fetch(request).catch(async () => {
      const cached = await caches.match(request)
      return cached || new Response(null, { status: 504 })
    })
  )
})
