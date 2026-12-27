const CACHE_NAME = 'barber-cash-v2';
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

// Resposta com arquivos do Cache
self.addEventListener('fetch', e => {
  e.respondWith(
    caches.match(e.request).then(res => {
      return res || fetch(e.request);
    })
  );
});
