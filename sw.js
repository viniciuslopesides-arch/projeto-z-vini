const CACHE_NAME = 'vitinho-navalha-v4';
const assets = [
  './',
  './index.html',
  './dash.html',
  './css/index.css',
  './css/dash.css',
  './js/index.js',
  './js/dash.js',
  './icon.png',
  './manifest.json'
];

// Instalação do Service Worker e Cache dos arquivos
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(assets.map(url => new Request(url, { cache: 'reload' })));
    })
  );
});

// Apaga o cache da versão anterior
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(nomes => Promise.all(nomes.filter(n => n !== CACHE_NAME).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

// Busca a versão nova na internet; sem conexão, usa o cache
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        if (res.ok) { const copia = res.clone(); caches.open(CACHE_NAME).then(c => c.put(e.request, copia)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
