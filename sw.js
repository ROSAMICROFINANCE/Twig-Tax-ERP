// Twig Tax ERP offline cache. Change VERSION every time you upload new files.
const VERSION = 'twig-tax-erp-v6';
const FILES = ['./', './index.html', './style.css', './firebase-config.js', './js/fb.js', './js/app.js', './js/tax.js', './js/docs.js', './js/admin.js', './js/clients.js', './js/statements.js', './js/books.js', './js/safety.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './logo.jpg', './logo-doc.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== VERSION).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  // cache only the app's files, the Firebase library and fonts — never Firebase data calls
  const ok = u.origin === location.origin || u.hostname === 'www.gstatic.com' || u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com';
  if (!ok) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(VERSION).then(x => x.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request).then(m => m || caches.match('./index.html'))));
});
