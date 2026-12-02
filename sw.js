// Service worker : application utilisable hors ligne (cache de l'application et du jeu de base).
const CACHE = 'heliski-planner-ops-v14';
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css',
  'js/app.js', 'js/data.js', 'js/model.js', 'js/plan.js', 'js/variants.js', 'js/validate.js',
  'js/solvers/index.js', 'js/solvers/runtime.js', 'js/solvers/worker.js', 'js/solvers/sa/index.js', 'js/solvers/sa/sa.js',
  'js/render.js', 'js/terrain.js', 'js/ops.js', 'js/ops-ui.js', 'js/plans.js', 'data/base-dataset.json',
  'lib/leaflet/leaflet.js', 'lib/leaflet/leaflet.css',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-512-maskable.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Réseau d'abord (pour recevoir les mises à jour), cache en secours hors ligne.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
