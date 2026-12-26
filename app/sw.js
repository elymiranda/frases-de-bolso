// Guarda o app e os áudios já ouvidos no aparelho, para abrir rápido e funcionar offline.
let VERSAO = 'frases-de-bolso-v12'; // muda a cada versão do app
let AUDIOS = 'frases-de-bolso-audios'; // os áudios ficam num cache próprio, que sobrevive às atualizações
let BASE = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icone.svg',
  'silencio-1.mp3', 'silencio-3.mp3', 'silencio-6.mp3', 'silencio-12.mp3', 'silencio-20.mp3'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(BASE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== VERSAO && n !== AUDIOS).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  let url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Áudios: do cache, se já tiver; senão baixa e guarda.
  if (url.pathname.includes('/audios/') || url.pathname.includes('/fundos/')) {
    e.respondWith(
      caches.open(AUDIOS).then(async (cache) => {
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
  // cache: 'no-cache' evita o cache de 10 min do GitHub Pages, que segurava versões velhas do app.
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) caches.open(VERSAO).then((c) => c.put(e.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
