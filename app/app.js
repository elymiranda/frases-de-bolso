// Frases de bolso: escolhe um momento, sorteia frases e toca o áudio.
//
// "Tocar em sequência": o celular sorteia as frases na hora e emenda os MP3
// num único arquivo (sem recomprimir). Um arquivo só continua tocando com a
// tela desligada; trocar de áudio a cada frase, não.

let MODOS = [
  { id: 'serenidade', nome: '🌙 Dormir' },
  { id: 'motivacao', nome: '☀️ Começar o dia' },
  { id: 'ironia', nome: '🎭 Alfinetar' },
  { id: 'zoacao', nome: '😂 Rir' },
  { id: 'reflexao', nome: '🧠 Refletir' },
  { id: 'aleatorio', nome: '🎲 Qualquer uma' },
  { id: 'favoritas', nome: '⭐ Favoritas' },
];
let MAX_NA_SESSAO = 60;   // frases por sessão em sequência (depois recomeça)
let SILENCIO_INICIAL = 1; // segundos antes da primeira frase, para a saída de som "acordar"
let RECUO = 0.3;          // ao pular, começa um pouco antes da frase (ainda no silêncio)

let $ = (id) => document.getElementById(id);
let player = $('player');

let guardado = (chave, padrao) => {
  try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
};
let guardar = (chave, valor) => {
  try { localStorage.setItem(chave, JSON.stringify(valor)); } catch {}
};

let estado = {
  frases: [],
  porId: new Map(),
  modo: guardado('modo', 'serenidade'),
  favoritas: new Set(guardado('favoritas', [])),
  pesadas: guardado('pesadas', false),
  pausa: guardado('pausa', 6),
  timer: guardado('timer', 20),
  sequencia: false,
  baralho: [],
  atual: null,
  sessao: null,      // { url, itens: [{ id, inicio }] } quando tocando em sequência
  montando: false,
  fimDoTimer: null,
};

function frasesDoModo() {
  return estado.frases.filter((f) => {
    if (f.pesada && !estado.pesadas) return false;
    if (estado.modo === 'aleatorio') return true;
    if (estado.modo === 'favoritas') return estado.favoritas.has(f.id);
    return f.modo === estado.modo;
  });
}

let embaralhar = (lista) => {
  let c = [...lista];
  for (let i = c.length - 1; i > 0; i--) {
    let j = Math.floor(Math.random() * (i + 1));
    [c[i], c[j]] = [c[j], c[i]];
  }
  return c;
};

// Frase avulsa: sorteia sem repetir até passar por todas.
function proximaFrase() {
  let disponiveis = frasesDoModo();
  if (!disponiveis.length) return null;
  estado.baralho = estado.baralho.filter((f) => disponiveis.includes(f));
  if (!estado.baralho.length) {
    estado.baralho = embaralhar(disponiveis);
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
  let fav = !!frase && estado.favoritas.has(frase.id);
  $('btn-favorita').textContent = fav ? '★' : '☆';
  $('btn-favorita').classList.toggle('ativa', fav);
  $('contador').textContent = `${frasesDoModo().length} frases neste momento`;
  if (frase && 'mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: frase.frase, artist: frase.autor || 'Frases de bolso' });
  }
}

// ---------- MP3: emendar sem recomprimir e saber onde cada frase começa ----------

let cacheBytes = new Map();

async function baixar(url) {
  if (!cacheBytes.has(url)) {
    let promessa = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.arrayBuffer();
    }).then((b) => limparMp3(new Uint8Array(b)));
    promessa.catch(() => cacheBytes.delete(url));
    cacheBytes.set(url, promessa);
  }
  return cacheBytes.get(url);
}

// Tira a etiqueta ID3 e o quadro "Xing/Info" do início: no meio de um arquivo
// emendado eles atrapalham o cálculo de duração e o avanço do player.
function limparMp3(b) {
  let i = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    i = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f));
    if (b[5] & 0x10) i += 10;
  }
  let q = quadro(b, i);
  if (q) {
    let trecho = String.fromCharCode(...b.subarray(i + 4, i + Math.min(q.tamanho, 64)));
    if (trecho.includes('Xing') || trecho.includes('Info')) i += q.tamanho;
  }
  return b.subarray(i);
}

let BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
let TAXAS = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function quadro(b, i) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  let versao = (b[i + 1] >> 3) & 3;
  let camada = (b[i + 1] >> 1) & 3;
  let br = (b[i + 2] >> 4) & 15;
  let sr = (b[i + 2] >> 2) & 3;
  let pad = (b[i + 2] >> 1) & 1;
  if (camada !== 1 || versao === 1 || br === 0 || br === 15 || sr === 3) return null;
  let hz = TAXAS[versao][sr];
  let kbps = BITRATES[versao === 3 ? 1 : 2][br];
  let amostras = versao === 3 ? 1152 : 576;
  let tamanho = Math.floor(((versao === 3 ? 144 : 72) * kbps * 1000) / hz) + pad;
  return { tamanho, segundos: amostras / hz };
}

// Duração exata: soma os quadros de áudio, que é o que o player vai tocar.
function duracao(b) {
  let s = 0;
  for (let i = 0; i < b.length;) {
    let q = quadro(b, i);
    if (q) { s += q.segundos; i += q.tamanho; } else i++;
  }
  return s;
}

async function montarSessao() {
  let frases = embaralhar(frasesDoModo()).slice(0, MAX_NA_SESSAO);
  if (!frases.length) return null;
  estado.montando = true;
  $('contador').textContent = `Preparando ${frases.length} frases…`;
  try {
    let [inicio, pausa] = await Promise.all([baixar(`silencio-${SILENCIO_INICIAL}.mp3`), baixar(`silencio-${estado.pausa}.mp3`)]);
    let audios = [];
    // Baixa de 6 em 6 (ficam guardados no aparelho para as próximas vezes).
    for (let i = 0; i < frases.length; i += 6) {
      audios.push(...await Promise.all(frases.slice(i, i + 6).map((f) => baixar(`audios/${f.audio}`))));
      $('contador').textContent = `Preparando ${audios.length}/${frases.length} frases…`;
    }
    let partes = [inicio];
    let itens = [];
    let t = duracao(inicio);
    let dPausa = duracao(pausa);
    frases.forEach((f, i) => {
      itens.push({ id: f.id, inicio: t });
      partes.push(audios[i], pausa);
      t += duracao(audios[i]) + dPausa;
    });
    return { url: URL.createObjectURL(new Blob(partes, { type: 'audio/mpeg' })), itens, modo: estado.modo };
  } finally {
    estado.montando = false;
  }
}

function descartarSessao() {
  if (estado.sessao) URL.revokeObjectURL(estado.sessao.url);
  estado.sessao = null;
}

function indiceNaSessao(tempo) {
  let itens = estado.sessao.itens;
  let i = 0;
  while (i + 1 < itens.length && itens[i + 1].inicio <= tempo + 0.05) i++;
  return i;
}

function irPara(indice) {
  let item = estado.sessao.itens[indice];
  mostrar(estado.porId.get(item.id));
  player.currentTime = Math.max(0, item.inicio - RECUO);
  player.play().catch(() => {});
}

// ---------- Tocar ----------

function soltarPlayer() {
  player.pause();
  player.loop = false;
  player.removeAttribute('src');
  player.load();
}

async function tocarSequencia() {
  if (estado.montando) return;
  descartarSessao();
  let sessao = await montarSessao().catch((e) => {
    $('contador').textContent = 'Não consegui preparar as frases. Confira a internet e tente de novo.';
    console.error(e);
    return null;
  });
  if (!sessao || !estado.sequencia || sessao.modo !== estado.modo) { if (sessao) URL.revokeObjectURL(sessao.url); return; }
  estado.sessao = sessao;
  mostrar(estado.porId.get(sessao.itens[0].id));
  player.src = sessao.url;
  player.loop = true; // ao fim, recomeça (o timer do modo Dormir para antes)
  player.play().catch(() => {});
  estado.fimDoTimer = estado.modo === 'serenidade' && estado.timer ? Date.now() + estado.timer * 60000 : null;
}

function tocarAvulsa() {
  if (!estado.atual) mostrar(proximaFrase());
  if (!estado.atual) return;
  player.loop = false;
  player.src = `audios/${estado.atual.audio}`;
  player.play().catch(() => {});
}

function avancar() {
  if (estado.sessao) {
    irPara((indiceNaSessao(player.currentTime) + 1) % estado.sessao.itens.length);
    return;
  }
  mostrar(proximaFrase());
  tocarAvulsa();
}

function pararSequencia() {
  estado.sequencia = false;
  $('chk-sequencia').checked = false;
  estado.fimDoTimer = null;
  descartarSessao();
  soltarPlayer();
}

function escolherModo(id) {
  estado.modo = id;
  guardar('modo', id);
  estado.baralho = [];
  descartarSessao();
  soltarPlayer();
  document.querySelectorAll('.modo').forEach((b) => b.setAttribute('aria-pressed', b.dataset.id === id));
  mostrar(proximaFrase());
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
  let temAlgo = player.currentSrc && player.currentTime > 0 && !player.ended;
  if (estado.sequencia) {
    if (estado.sessao && temAlgo) player.play();
    else tocarSequencia();
  } else if (temAlgo && !estado.sessao) {
    player.play();
  } else {
    tocarAvulsa();
  }
});

$('btn-proxima').addEventListener('click', avancar);

$('btn-favorita').addEventListener('click', () => {
  let f = estado.atual;
  if (!f) return;
  estado.favoritas.has(f.id) ? estado.favoritas.delete(f.id) : estado.favoritas.add(f.id);
  guardar('favoritas', [...estado.favoritas]);
  mostrar(f);
});

$('chk-sequencia').addEventListener('change', (e) => {
  estado.sequencia = e.target.checked;
  descartarSessao();
  soltarPlayer();
});

player.addEventListener('play', () => {
  atualizarBotaoTocar();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
});
player.addEventListener('pause', () => {
  atualizarBotaoTocar();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
});
player.addEventListener('ended', atualizarBotaoTocar);

// Em sequência: acompanha a frase que está tocando e o timer do modo Dormir.
// (timeupdate continua chegando com a tela desligada enquanto o áudio toca.)
player.addEventListener('timeupdate', () => {
  if (!estado.sessao) return;
  let frase = estado.porId.get(estado.sessao.itens[indiceNaSessao(player.currentTime)].id);
  if (frase && frase !== estado.atual) mostrar(frase);
  if (estado.fimDoTimer && Date.now() > estado.fimDoTimer) pararSequencia();
});

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => player.play());
  navigator.mediaSession.setActionHandler('pause', () => player.pause());
  navigator.mediaSession.setActionHandler('nexttrack', avancar);
  navigator.mediaSession.setActionHandler('stop', pararSequencia);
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
  if (!estado.sessao) mostrar(estado.atual && (!estado.atual.pesada || estado.pesadas) ? estado.atual : proximaFrase());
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
  estado.porId = new Map(estado.frases.map((f) => [f.id, f]));
  if (!estado.frases.length) {
    $('frase').textContent = 'Os áudios ainda estão sendo gerados. Volte daqui a pouco.';
    return;
  }
  escolherModo(estado.modo);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
iniciar();
