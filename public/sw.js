const CACHE_NAME = 'aurex-music-v11';
const IMAGE_CACHE = 'aurex-art-v1';
const AUDIO_CACHE = 'aurex-audio-v1';
const MAX_AUDIO_CACHE = 12;
const MAX_IMAGE_CACHE = 80;
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/aurex-logo.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png'
];

const pendingAudioFetches = new Set();
const cachedAudioUrls = new Set();

caches.open(AUDIO_CACHE)
  .then((cache) => cache.keys())
  .then((keys) => {
    for (const k of keys) cachedAudioUrls.add(k.url);
  })
  .catch(() => {});

async function enforceCacheLimit(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length >= maxEntries) {
      const removeCount = keys.length - maxEntries + 1;
      for (let i = 0; i < removeCount; i++) {
        if (cacheName === AUDIO_CACHE) cachedAudioUrls.delete(keys[i].url);
        await cache.delete(keys[i]);
      }
    }
  } catch {
    // ignore storage eviction error
  }
}

async function serveAudioWithRange(request, cachedResponse) {
  const blob = await cachedResponse.blob();
  const total = blob.size;
  const contentType = cachedResponse.headers.get('Content-Type') || 'audio/mp4';
  const rangeHeader = request.headers.get('range');
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
    'Cross-Origin-Resource-Policy': 'cross-origin'
  };

  if (!rangeHeader) {
    return new Response(blob, {
      status: 200,
      statusText: 'OK',
      headers: {
        ...corsHeaders,
        'Content-Type': contentType,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes'
      }
    });
  }

  const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
  if (!match) {
    return new Response(blob, {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': contentType, 'Accept-Ranges': 'bytes' }
    });
  }

  const start = Number(match[1]);
  const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;

  if (Number.isNaN(start) || start < 0 || start >= total || end < start) {
    return new Response(null, {
      status: 416,
      statusText: 'Range Not Satisfiable',
      headers: { ...corsHeaders, 'Content-Range': `bytes */${total}` }
    });
  }

  const sliced = blob.slice(start, end + 1, contentType);
  return new Response(sliced, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      ...corsHeaders,
      'Content-Type': contentType,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(sliced.size),
      'Accept-Ranges': 'bytes'
    }
  });
}

async function precacheAudioUrl(url) {
  if (!url || pendingAudioFetches.has(url)) return;
  pendingAudioFetches.add(url);
  try {
    const cache = await caches.open(AUDIO_CACHE);
    const existing = await cache.match(url);
    if (existing) {
      cachedAudioUrls.add(url);
      return;
    }

    const resp = await fetch(url, { mode: 'cors' });
    if (resp && resp.ok && resp.status === 200) {
      await enforceCacheLimit(AUDIO_CACHE, MAX_AUDIO_CACHE);
      await cache.put(url, resp);
      cachedAudioUrls.add(url);
    }
  } catch {
    // ignore background precache failures on slow/offline links
  } finally {
    pendingAudioFetches.delete(url);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const allowed = new Set([CACHE_NAME, IMAGE_CACHE, AUDIO_CACHE]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !allowed.has(k)).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || !data.type) return;
  if (data.type === 'PRECACHE_AUDIO' && typeof data.url === 'string') {
    event.waitUntil(precacheAudioUrl(data.url));
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let url;
  try {
    url = new URL(event.request.url);
  } catch {
    return;
  }

  // Bypass live search / metadata / lyrics API calls, embed bridge, signed YTM streams, and APK downloads
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/yt-embed.html' ||
    url.pathname.toLowerCase().endsWith('.apk') ||
    url.hostname.includes('lrclib.net') ||
    url.hostname.includes('itunes.apple.com') ||
    url.hostname.includes('googlevideo.com') ||
    url.hostname.includes('youtube.com') ||
    url.hostname.includes('ytimg.com')
  ) {
    return;
  }

  const isAudioRequest =
    event.request.destination === 'audio' ||
    url.hostname.includes('aac.saavncdn.com') ||
    /\.(mp4|m4a|mp3|aac|webm)$/i.test(url.pathname);

  // Audio playback requests: only intercept when offline or pre-cached; otherwise let native Chrome range streaming handle background playback directly
  if (isAudioRequest) {
    const isOffline = typeof self.navigator !== 'undefined' && self.navigator.onLine === false;
    if (cachedAudioUrls.has(url.href) || isOffline) {
      event.respondWith(
        caches.open(AUDIO_CACHE)
          .then(async (cache) => {
            const cached = await cache.match(url.href);
            if (cached) {
              cachedAudioUrls.add(url.href);
              return serveAudioWithRange(event.request, cached);
            }
            return fetch(event.request);
          })
          .catch(() => fetch(event.request))
      );
    }
    return;
  }

  // Never intercept arbitrary non-audio Range requests
  if (event.request.headers.has('range')) {
    return;
  }

  // Cache cover art images stale-while-revalidate to eliminate mobile launch dark flashes
  const isArtwork =
    event.request.destination === 'image' ||
    url.hostname.includes('saavncdn.com') ||
    url.hostname.includes('mzstatic.com') ||
    url.hostname.includes('dzcdn.net');

  if (isArtwork) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then((cache) =>
        cache.match(event.request).then((cached) => {
          const networkFetch = fetch(event.request)
            .then((resp) => {
              if (resp && (resp.ok || resp.type === 'opaque')) {
                enforceCacheLimit(IMAGE_CACHE, MAX_IMAGE_CACHE).then(() => {
                  cache.put(event.request, resp.clone()).catch(() => {});
                });
              }
              return resp;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
    return;
  }

  // Cache immutable hashed Vite assets + app icons cache-first
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/'))
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request).then((resp) => {
            if (resp && resp.ok) {
              cache.put(event.request, resp.clone()).catch(() => {});
            }
            return resp;
          });
        })
      )
    );
    return;
  }

  // HTML page navigations: network-first with cached shell fallback
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          if (resp && resp.ok) {
            caches.open(CACHE_NAME).then((c) => c.put(event.request, resp.clone())).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('/index.html'))
    );
  }
});
