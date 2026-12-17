// AWE System Service Worker
// Version 1.2.0

const CACHE_NAME = 'awe-system-v2';
const STATIC_CACHE = 'awe-static-v2';
const DYNAMIC_CACHE = 'awe-dynamic-v2';
const RUNTIME_CACHE = 'awe-runtime-v1';

// Never cache responses larger than this (64 MB). On-device LLM models are
// 0.5–1.6 GB downloads that must never enter Cache Storage (they live in
// IndexedDB via the ModelDownloader).
const MAX_CACHEABLE_BYTES = 64 * 1024 * 1024;

// Version-pinned runtime assets (spec L2/L8: offline cold start). The
// MediaPipe WASM/JS runtime is immutable for a given package version, so a
// cache-first strategy is safe and fixes the audit's V7 finding ("works
// offline" unverified because cross-origin WASM was never cached). Model
// WEIGHTS are intentionally NOT cached here (IndexedDB, too large).
const PINNED_RUNTIME_ORIGINS = ['https://cdn.jsdelivr.net', 'https://unpkg.com'];
function isPinnedRuntimeAsset(url) {
  if (!PINNED_RUNTIME_ORIGINS.includes(url.origin)) return false;
  return (
    url.pathname.includes('/@mediapipe/tasks-genai@') &&
    (url.pathname.includes('/wasm/') || url.pathname.includes('/+esm') || url.pathname.includes('genai_bundle.mjs'))
  );
}

function isCacheable(response) {
  if (response.status !== 200) return false;
  const length = Number(response.headers.get('content-length'));
  return !(Number.isFinite(length) && length > MAX_CACHEABLE_BYTES);
}

// Assets to cache immediately
const STATIC_ASSETS = [
  '/',
  '/manifest.json',
  '/squ_logo.png'
];

// Install event - cache static assets
self.addEventListener('install', (event) => {
  console.log('[Service Worker] Installing...');
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => {
        console.log('[Service Worker] Caching static assets');
        return cache.addAll(STATIC_ASSETS);
      })
      .then(() => self.skipWaiting())
      .catch((error) => {
        console.error('[Service Worker] Cache failed:', error);
      })
  );
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  console.log('[Service Worker] Activating...');
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames
            .filter((name) => name !== STATIC_CACHE && name !== DYNAMIC_CACHE && name !== RUNTIME_CACHE)
            .map((name) => {
              console.log('[Service Worker] Deleting old cache:', name);
              return caches.delete(name);
            })
        );
      })
      .then(() => self.clients.claim())
  );
});

// Fetch event - serve from cache, fallback to network
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests
  if (request.method !== 'GET') {
    return;
  }

  // Skip API requests (they need fresh data)
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Pass most cross-origin requests through untouched. Model downloads from
  // huggingface.co must NOT be cloned into Cache Storage (0.5–1.6 GB would
  // crash mobile tabs and waste the storage quota).
  // EXCEPTION: version-pinned runtime assets (MediaPipe WASM/JS) are served
  // cache-first from RUNTIME_CACHE so on-device assessment can cold-start in
  // airplane mode (spec L8, fixes audit V7).
  if (url.origin !== self.location.origin) {
    if (isPinnedRuntimeAsset(url)) {
      event.respondWith(
        caches.open(RUNTIME_CACHE).then(async (cache) => {
          const cached = await cache.match(request);
          if (cached) return cached;
          const response = await fetch(request);
          if (response.ok && isCacheable(response)) {
            await cache.put(request, response.clone());
          }
          return response;
        })
      );
    }
    return;
  }

  // Partial-content responses cannot be stored in Cache Storage.
  if (request.headers.has('range')) {
    return;
  }

  // For navigation requests, try network first, then cache
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Cache successful responses
          if (isCacheable(response)) {
            const responseClone = response.clone();
            caches.open(DYNAMIC_CACHE).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return response;
        })
        .catch(() => {
          return caches.match(request).then((cachedResponse) => {
            return cachedResponse || caches.match('/');
          });
        })
    );
    return;
  }

  // For other requests, try cache first, then network
  event.respondWith(
    caches.match(request)
      .then((cachedResponse) => {
        if (cachedResponse) {
          // Return cached response and update cache in background
          fetch(request)
            .then((response) => {
              if (isCacheable(response)) {
                caches.open(DYNAMIC_CACHE).then((cache) => {
                  cache.put(request, response);
                });
              }
            })
            .catch(() => {});
          return cachedResponse;
        }

        // Not in cache, fetch from network
        return fetch(request)
          .then((response) => {
            // Cache successful responses
            if (isCacheable(response)) {
              const responseClone = response.clone();
              caches.open(DYNAMIC_CACHE).then((cache) => {
                cache.put(request, responseClone);
              });
            }
            return response;
          });
      })
  );
});

// Handle messages from the app
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Background sync for pending essays (if supported)
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-essays') {
    console.log('[Service Worker] Syncing pending essays...');
    // Handle offline essay sync when back online
  }
});

console.log('[Service Worker] Registered');
