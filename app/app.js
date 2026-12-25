// Frases de bolso: escolhe um momento, sorteia frases sem repetir e toca o áudio.

let MODOS = [
  { id: 'serenidade', nome: '🌙 Dormir' },
  { id: 'motivacao', nome: '☀️ Começar o dia' },
  { id: 'ironia', nome: '🎭 Alfinetar' },
  { id: 'zoacao', nome: '😂 Rir' },
  { id: 'reflexao', nome: '🧠 Refletir' },
  { id: 'aleatorio', nome: '🎲 Qualquer uma' },
  { id: 'favoritas', nome: '⭐ Favoritas' },
];

let $ = (id) => document.getElementById(id);
let player = $('player');

// Preferências ficam no próprio aparelho.
let guardado = (chave, padrao) => {
  try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
};
let guardar = (chave, valor) => {
  try { localStorage.setItem(chave, JSON.stringify(valor)); } catch {}
};

let estado = {
  frases: [],
  modo: guardado('modo', 'serenidade'),
  favoritas: new Set(guardado('favoritas', [])),
  pesadas: guardado('pesadas', false),
  pausa: guardado('pausa', 6),
  timer: guardado('timer', 20),
  baralho: [],
  atual: null,
  sequencia: false,
  tocandoPausa: false,
  fimDoTimer: null,
  faixas: {},        // app/faixas/indice.json: uma faixa contínua por modo
  naFaixa: false,    // tocando a faixa contínua (funciona com a tela desligada)
};

let porId = new Map();

// Em sequência, os modos com faixa tocam um arquivo único: o celular não
// interrompe isso com a tela desligada, ao contrário de trocar de áudio.
function faixaDoModo() {
  return estado.sequencia ? estado.faixas[estado.modo] : null;
}

function itemAtualDaFaixa(faixa, tempo) {
  let i = 0;
  while (i + 1 < faixa.itens.length && faixa.itens[i + 1].inicio <= tempo + 0.05) i++;
  return i;
}

function tocarFaixa(faixa, indice) {
  estado.naFaixa = true;
  estado.tocandoPausa = false;
  let src = `faixas/${faixa.arquivo}`;
  // Começa um pouco antes da frase, ainda no silêncio da pausa anterior, para não perder a primeira sílaba.
  let iniciar = () => { player.currentTime = Math.max(0, faixa.itens[indice].inicio - 0.3); player.play().catch(() => {}); };
  if (!player.src.endsWith(src)) {
    player.src = src;
    player.loop = true;
    player.addEventListener('loadedmetadata', iniciar, { once: true });
    player.load();
  } else {
    iniciar();
  }
}

function soltarPlayer() {
  player.pause();
  player.loop = false;
  player.removeAttribute('src');
  player.load();
}

function sairDaFaixa() {
  if (!estado.naFaixa) return;
  estado.naFaixa = false;
  soltarPlayer();
}

function frasesDoModo() {
  return estado.frases.filter((f) => {
    if (f.pesada && !estado.pesadas) return false;
    if (estado.modo === 'aleatorio') return true;
    if (estado.modo === 'favoritas') return estado.favoritas.has(f.id);
    return f.modo === estado.modo;
  });
}

// Embaralha e só repete quando todas já passaram.
function proximaFrase() {
  let disponiveis = frasesDoModo();
  if (!disponiveis.length) return null;
  estado.baralho = estado.baralho.filter((f) => disponiveis.includes(f));
  if (!estado.baralho.length) {
    estado.baralho = [...disponiveis].sort(() => Math.random() - 0.5);
    if (estado.atual && estado.baralho.length > 1 && estado.baralho[0] === estado.atual) estado.baralho.push(estado.baralho.shift());
  }
  return estado.baralho.shift();
}

function mostrar(frase) {
  estado.atual = frase;
  $('frase').textContent = frase ? frase.frase : estado.modo === 'favoritas'
    ? 'Nenhuma favorita ainda. Toque na estrela de uma frase para guardá-la aqui.'
    : 'Nenhuma frase neste momento.';
  $('autor').textContent = frase?.autor ? `— ${frase.autor}` : '';
  $('btn-favorita').textContent = frase && estado.favoritas.has(frase.id) ? '★' : '☆';
  $('btn-favorita').classList.toggle('ativa', !!frase && estado.favoritas.has(frase.id));
  $('contador').textContent = `${frasesDoModo().length} frases neste momento`;
  if (frase && 'mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: frase.frase, artist: frase.autor || 'Frases de bolso' });
  }
}

function tocar() {
  if (!estado.atual) return;
  let faixa = faixaDoModo();
  if (faixa) {
    let i = Math.floor(Math.random() * faixa.itens.length);
    mostrar(porId.get(faixa.itens[i].id));
    tocarFaixa(faixa, i);
    return;
  }
  sairDaFaixa();
  estado.tocandoPausa = false;
  player.src = `audios/${estado.atual.audio}`;
  player.play().catch(() => {});
}

// A pausa entre frases é um áudio de silêncio, não um setTimeout: com a tela
// desligada o navegador congela timers, mas segue tocando áudio sem parar.
function tocarPausa() {
  estado.tocandoPausa = true;
  player.src = `silencio-${estado.pausa}.mp3`;
  player.play().catch(() => {});
}

function avancar({ tocarDepois = true } = {}) {
  let faixa = faixaDoModo();
  if (faixa && estado.naFaixa && tocarDepois) {
    let i = (itemAtualDaFaixa(faixa, player.currentTime) + 1) % faixa.itens.length;
    mostrar(porId.get(faixa.itens[i].id));
    tocarFaixa(faixa, i);
    return;
  }
  mostrar(proximaFrase());
  if (tocarDepois) tocar();
}

function escolherModo(id) {
  estado.modo = id;
  guardar('modo', id);
  estado.baralho = [];
  estado.naFaixa = false;
  estado.tocandoPausa = false;
  soltarPlayer();
  document.querySelectorAll('.modo').forEach((b) => b.setAttribute('aria-pressed', b.dataset.id === id));
  avancar({ tocarDepois: false });
}

function atualizarBotaoTocar() {
  $('btn-tocar').textContent = player.paused ? '▶' : '❚❚';
}

// ---------- Eventos ----------

$('modos').append(...MODOS.map((m) => {
  let b = document.createElement('button');
  b.className = 'modo';
  b.dataset.id = m.id;
  b.textContent = m.nome;
  b.addEventListener('click', () => escolherModo(m.id));
  return b;
}));

$('btn-tocar').addEventListener('click', () => {
  if (!player.paused) { player.pause(); return; }
  if (!estado.atual) avancar();
  else if ((estado.naFaixa || !estado.tocandoPausa) && player.src && player.currentTime > 0 && !player.ended) player.play();
  else tocar();
  if (estado.sequencia && estado.modo === 'serenidade' && estado.timer) {
    estado.fimDoTimer = Date.now() + estado.timer * 60000;
  }
});

$('btn-proxima').addEventListener('click', () => avancar());

$('btn-favorita').addEventListener('click', () => {
  let f = estado.atual;
  if (!f) return;
  estado.favoritas.has(f.id) ? estado.favoritas.delete(f.id) : estado.favoritas.add(f.id);
  guardar('favoritas', [...estado.favoritas]);
  mostrar(f);
});

$('chk-sequencia').addEventListener('change', (e) => {
  estado.sequencia = e.target.checked;
  if (!estado.sequencia) sairDaFaixa();
  estado.fimDoTimer = estado.sequencia && estado.modo === 'serenidade' && estado.timer
    ? Date.now() + estado.timer * 60000 : null;
});

player.addEventListener('play', () => {
  atualizarBotaoTocar();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
});
player.addEventListener('pause', () => {
  atualizarBotaoTocar();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
});
// Na faixa contínua, acompanha qual frase está tocando e o timer do modo Dormir.
player.addEventListener('timeupdate', () => {
  if (!estado.naFaixa) return;
  let faixa = estado.faixas[estado.modo];
  if (!faixa) return;
  let frase = porId.get(faixa.itens[itemAtualDaFaixa(faixa, player.currentTime)].id);
  if (frase && frase !== estado.atual) mostrar(frase);
  if (estado.fimDoTimer && Date.now() > estado.fimDoTimer) {
    estado.fimDoTimer = null;
    estado.sequencia = false;
    $('chk-sequencia').checked = false;
    sairDaFaixa();
  }
});

// Fora da faixa (Qualquer uma, Favoritas): encadeado pelo fim de cada áudio.
player.addEventListener('ended', () => {
  if (estado.naFaixa) return;
  if (estado.tocandoPausa) { avancar(); return; }
  if (!estado.sequencia) { atualizarBotaoTocar(); return; }
  if (estado.fimDoTimer && Date.now() > estado.fimDoTimer) {
    estado.sequencia = false;
    $('chk-sequencia').checked = false;
    atualizarBotaoTocar();
    return;
  }
  tocarPausa();
});

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => player.play());
  navigator.mediaSession.setActionHandler('pause', () => player.pause());
  navigator.mediaSession.setActionHandler('nexttrack', () => avancar());
  navigator.mediaSession.setActionHandler('stop', () => { estado.sequencia = false; $('chk-sequencia').checked = false; player.pause(); });
}

// Opções
$('btn-config').addEventListener('click', () => $('config').showModal());
$('btn-fechar').addEventListener('click', () => $('config').close());
$('chk-pesadas').checked = estado.pesadas;
$('sel-pausa').value = String(estado.pausa);
$('sel-timer').value = String(estado.timer);
$('chk-pesadas').addEventListener('change', (e) => {
  estado.pesadas = e.target.checked;
  guardar('pesadas', estado.pesadas);
  estado.baralho = [];
  mostrar(estado.atual && (!estado.atual.pesada || estado.pesadas) ? estado.atual : proximaFrase());
});
$('sel-pausa').addEventListener('change', (e) => { estado.pausa = Number(e.target.value); guardar('pausa', estado.pausa); });
$('sel-timer').addEventListener('change', (e) => { estado.timer = Number(e.target.value); guardar('timer', estado.timer); });

// ---------- Início ----------

async function iniciar() {
  try {
    let res = await fetch('frases.json', { cache: 'no-cache' });
    estado.frases = await res.json();
  } catch {
    estado.frases = [];
  }
  porId = new Map(estado.frases.map((f) => [f.id, f]));
  try {
    let res = await fetch('faixas/indice.json', { cache: 'no-cache' });
    estado.faixas = res.ok ? await res.json() : {};
  } catch {
    estado.faixas = {};
  }
  if (!estado.frases.length) {
    $('frase').textContent = 'Os áudios ainda estão sendo gerados. Volte daqui a pouco.';
    return;
  }
  escolherModo(estado.modo);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
iniciar();
