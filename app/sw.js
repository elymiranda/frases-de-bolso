// Guarda o app e os áudios já ouvidos no aparelho, para abrir rápido e funcionar offline.
let VERSAO = 'frases-de-bolso-v1';
let BASE = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icone.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(BASE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== VERSAO).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  let url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Áudios: do cache, se já tiver; senão baixa e guarda.
  if (url.pathname.includes('/audios/')) {
    e.respondWith(
      caches.open(VERSAO).then(async (cache) => {
        let salvo = await cache.match(e.request, { ignoreSearch: true });
        if (salvo) return salvo;
        let res = await fetch(e.request);
        if (res.ok && res.status === 200) cache.put(e.request, res.clone());
        return res;
      }),
    );
    return;
  }

  // Resto (inclui frases.json): tenta a rede para pegar frases novas; sem internet, usa o cache.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) caches.open(VERSAO).then((c) => c.put(e.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
