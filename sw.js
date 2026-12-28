// Service worker: makes the app work with no connection.
// It only ever serves and caches this app's own files. It never sees patient
// values (those live in page memory and are not part of any request).
const CACHE = 'imcalc-v11';
// Voice and photo-reading engines and models are big and change rarely, so they keep
// their own cache that survives app updates (bump this name when they change).
const ENGINES = 'imcalc-engines-v1';
const isEngine = url => /\/(vendor|models)\//.test(url.pathname);
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/engine.js', 'js/scores.js', 'js/variables.js', 'js/parser.js', 'js/speech.js', 'js/stt-worker.js',
  'js/spoken.js', 'js/voice.js', 'js/vosk-worker.js', 'js/mic-worklet.js',
  'js/photo.js', 'js/ocr.js', 'js/ocr-prep.js', 'js/labtext.js', 'js/ocr-paddle.js', 'js/ocr-paddle-worker.js', 'js/tess-worker.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's own HTTP cache, so an update never stores an old copy of a file.
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== ENGINES).map(k => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(isEngine(url) ? ENGINES : CACHE);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(e.request);
    // Voice and photo-reading engines and models are large, so they are cached the first time they are used.
    if (res.ok && res.status === 200) cache.put(e.request, res.clone());
    return res;
  })());
});
