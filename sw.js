const CACHE_NAME = 'radarshare-shell-v2';

const APP_SHELL_URLS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icons/icon.svg',
  './js/app.js',
  './js/webrtc-mesh.js',
  './js/preview-engine.js',
  './js/telemetry.js',
  './js/optical-beam.js'
];

const CDN_URLS = [
  'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js',
  'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js'
];

const SHARE_DB_NAME = 'radarshare-share-db';
const SHARE_STORE_NAME = 'shared-files';

function openShareDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeSharedPayload(payload) {
  const db = await openShareDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(SHARE_STORE_NAME);
    store.add(payload);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const allUrls = [...APP_SHELL_URLS, ...CDN_URLS];
      await Promise.allSettled(
        allUrls.map(async (url) => {
          try {
            const response = await fetch(url, { cache: 'reload' });
            if (response && response.ok) {
              await cache.put(url, response);
            }
          } catch (_) {
            // Ignore individual fetch failures during install so offline/partial setups don't block SW activation
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const rawFiles = formData.getAll('files') || [];
    const title = (formData.get('title') || '').toString();
    const text = (formData.get('text') || '').toString();
    const url = (formData.get('url') || '').toString();

    const files = [];
    for (const item of rawFiles) {
      if (item && typeof item.arrayBuffer === 'function' && item.size > 0) {
        const buffer = await item.arrayBuffer();
        files.push({
          name: item.name || 'shared-file',
          type: item.type || 'application/octet-stream',
          size: item.size,
          lastModified: item.lastModified || Date.now(),
          buffer
        });
      }
    }

    await storeSharedPayload({
      createdAt: Date.now(),
      title,
      text,
      url,
      files
    });
  } catch (err) {
    // Even if parsing fails, redirect back to app
    console.error('[SW] Share target error:', err);
  }

  return Response.redirect('/?shared=1', 303);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(handleShareTarget(req));
    return;
  }

  if (req.method !== 'GET') {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req, { ignoreSearch: url.origin === self.location.origin });
      if (cached) {
        return cached;
      }

      try {
        const networkResponse = await fetch(req);
        if (networkResponse && networkResponse.ok && (url.origin === self.location.origin || CDN_URLS.includes(req.url))) {
          cache.put(req, networkResponse.clone());
        }
        return networkResponse;
      } catch (err) {
        if (req.mode === 'navigate') {
          const fallback = await cache.match('./index.html');
          if (fallback) return fallback;
        }
        throw err;
      }
    })()
  );
});
