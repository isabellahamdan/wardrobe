const CACHE_NAME = 'wardrobe-v2';
const SHARED_QUEUE_KEY = '/shared-queue';
const SHARED_ITEM_PREFIX = '/shared-data/';
// Base64 inflates media by ~33% and cache storage is quota-limited, so very
// large videos are stored as metadata only (title/text/url still import).
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;

self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  // Drop old caches, but keep any not-yet-imported shared items by moving
  // them into the new cache first.
  const cacheNames = await caches.keys();
  for (const name of cacheNames) {
    if (name === CACHE_NAME) continue;
    const oldCache = await caches.open(name);
    const queueResponse = await oldCache.match(SHARED_QUEUE_KEY);
    const legacyResponse = await oldCache.match('/shared-data');
    if (queueResponse || legacyResponse) {
      const newCache = await caches.open(CACHE_NAME);
      if (queueResponse) {
        const ids = await queueResponse.clone().json().catch(() => []);
        for (const id of Array.isArray(ids) ? ids : []) {
          const item = await oldCache.match(SHARED_ITEM_PREFIX + id);
          if (item) await newCache.put(SHARED_ITEM_PREFIX + id, item);
        }
        await newCache.put(SHARED_QUEUE_KEY, queueResponse);
      }
      if (legacyResponse) await newCache.put('/shared-data', legacyResponse);
    }
    await caches.delete(name);
  }
  await clients.claim();
})()));

// Chunked base64: spreading a whole media buffer into String.fromCharCode
// throws on large photos/videos.
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK_SIZE));
  }
  return btoa(binary);
}

function makeSharedId() {
  if (self.crypto && typeof self.crypto.randomUUID === 'function') {
    return self.crypto.randomUUID();
  }
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

async function enqueueSharedItem(sharedData) {
  const cache = await caches.open(CACHE_NAME);
  const id = makeSharedId();
  sharedData.id = id;
  await cache.put(
    SHARED_ITEM_PREFIX + id,
    new Response(JSON.stringify(sharedData), {
      headers: { 'Content-Type': 'application/json' },
    })
  );
  let ids = [];
  const queueResponse = await cache.match(SHARED_QUEUE_KEY);
  if (queueResponse) {
    ids = await queueResponse.json().catch(() => []);
    if (!Array.isArray(ids)) ids = [];
  }
  ids.push(id);
  await cache.put(
    SHARED_QUEUE_KEY,
    new Response(JSON.stringify(ids), {
      headers: { 'Content-Type': 'application/json' },
    })
  );
  return id;
}

// Handle share target
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  if (url.pathname === '/share-target' && e.request.method === 'POST') {
    e.respondWith((async () => {
      try {
        const formData = await e.request.formData();
        const title = formData.get('title') || '';
        const text = formData.get('text') || '';
        const sharedUrl = formData.get('url') || '';
        const mediaFile = formData.get('media');

        const sharedData = { title, text, url: sharedUrl, timestamp: Date.now() };

        if (mediaFile && typeof mediaFile.arrayBuffer === 'function' && mediaFile.size > 0) {
          sharedData.mediaType = mediaFile.type;
          sharedData.mediaName = mediaFile.name;
          if (mediaFile.size <= MAX_MEDIA_BYTES) {
            const buffer = await mediaFile.arrayBuffer();
            sharedData.mediaBase64 = `data:${mediaFile.type};base64,${arrayBufferToBase64(buffer)}`;
          } else {
            sharedData.mediaTooLarge = true;
          }
        }

        await enqueueSharedItem(sharedData);
        return Response.redirect('/?tab=inspiration&shared=1', 303);
      } catch (err) {
        // Never strand the user on a failed share POST.
        return Response.redirect('/?tab=inspiration&shared=error', 303);
      }
    })());
  }
});
