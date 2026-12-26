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
let VERSAO_APP = '13 · 26/12 18h45';
let REPO = 'elymiranda/frases-de-bolso';
let CATEGORIAS = ['Serenidade', 'Motivação', 'Filosófica', 'Trabalho', 'Finanças', 'Política', 'Convivência', 'Ironia', 'Zoação'];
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
  historico: [], // frases avulsas já mostradas, para o botão voltar
  fundo: guardado('fundo', ''),
  volumeFundo: guardado('volumeFundo', 0.35),
  atual: null,
  sessao: null,      // { url, itens: [{ id, inicio }] } quando tocando em sequência
  montando: false,
  fimDoTimer: null,
  token: guardado('token', ''),          // token do GitHub: só neste aparelho
  pendentes: guardado('pendentes', []),  // edições enviadas que ainda não chegaram ao app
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
  $('aviso').hidden = !frase?.pendente;
  $('aviso').textContent = 'Atualizando… o áudio novo fica pronto em uns 2 a 3 minutos.';
  $('acoes').hidden = !estado.token || !estado.modoEdicao || !frase;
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
let CACHE_AUDIOS = 'frases-de-bolso-audios'; // o mesmo nome usado no sw.js

// ---------- Frases guardadas no aparelho (offline) ----------

let urlAudio = (f) => new URL(`audios/${f.audio}`, location.href).href;

async function audiosGuardados() {
  if (!('caches' in window)) return new Set();
  let cache = await caches.open(CACHE_AUDIOS);
  return new Set((await cache.keys()).map((r) => r.url.split('?')[0]));
}

let baixandoTudo = null;
// Baixa para o aparelho os áudios que faltam (e apaga os que não existem mais).
function baixarTodas({ silencioso = false } = {}) {
  if (baixandoTudo) return baixandoTudo;
  baixandoTudo = (async () => {
    let cache = await caches.open(CACHE_AUDIOS);
    let validas = new Set(estado.frases.map(urlAudio));
    for (let r of await cache.keys()) if (!r.url.includes('/fundos/') && !validas.has(r.url.split('?')[0])) await cache.delete(r);
    let guardados = await audiosGuardados();
    let faltam = [...validas].filter((u) => !guardados.has(u));
    let feitos = 0, falhas = 0;
    for (let i = 0; i < faltam.length; i += 4) {
      await Promise.all(faltam.slice(i, i + 4).map(async (u) => {
        try {
          let res = await fetch(u, { cache: 'no-cache' });
          if (!res.ok) throw new Error(res.status);
          await cache.put(u, res);
          feitos++;
        } catch { falhas++; }
      }));
      if (!silencioso || $('config').open) $('status-offline').textContent = `Baixando… ${feitos + falhas}/${faltam.length}`;
    }
    await atualizarStatusOffline();
    if (!silencioso) avisar(falhas ? `Faltaram ${falhas} áudios (sem internet?). Tente de novo depois.` : 'Pronto: todas as frases funcionam sem internet.');
  })().catch(() => {}).finally(() => { baixandoTudo = null; });
  return baixandoTudo;
}

async function atualizarStatusOffline() {
  if (!('caches' in window)) { $('offline').hidden = true; return; }
  let guardados = await audiosGuardados();
  let total = estado.frases.length;
  let prontas = estado.frases.filter((f) => guardados.has(urlAudio(f))).length;
  let mb = '';
  try { let e = await navigator.storage.estimate(); mb = ` · ${(e.usage / 1e6).toFixed(0)} MB usados`; } catch {}
  $('status-offline').textContent = prontas >= total
    ? `✅ As ${total} frases estão guardadas no aparelho${mb}.`
    : `${prontas} de ${total} frases guardadas no aparelho${mb}.`;
  $('btn-baixar').hidden = prontas >= total;
}

// No Wi-Fi, baixa sozinho em segundo plano (no 4G, só se você pedir).
function baixarSeWifi() {
  let c = navigator.connection;
  if (c && c.type === 'wifi' && !c.saveData) baixarTodas({ silencioso: true });
}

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
  let todas = embaralhar(frasesDoModo());
  if (!todas.length) return null;
  // Se já houver bastante coisa guardada no aparelho, monta só com elas (começa na hora, sem gastar 4G).
  let guardados = await audiosGuardados().catch(() => new Set());
  let noAparelho = todas.filter((f) => guardados.has(urlAudio(f)));
  if (noAparelho.length >= Math.min(20, todas.length) || !navigator.onLine) todas = noAparelho.length ? noAparelho : todas;
  let frases = todas.slice(0, MAX_NA_SESSAO);
  estado.montando = true;
  $('contador').textContent = `Preparando ${frases.length} frases…`;
  try {
    let [inicio, pausa] = await Promise.all([baixar(`silencio-${SILENCIO_INICIAL}.mp3`), baixar(`silencio-${estado.pausa}.mp3`)]);
    let audios = [];
    // Baixa de 6 em 6 (ficam guardados no aparelho para as próximas vezes).
    for (let i = 0; i < frases.length; i += 6) {
      let lote = await Promise.allSettled(frases.slice(i, i + 6).map((f) => baixar(`audios/${f.audio}`)));
      audios.push(...lote.map((r) => (r.status === 'fulfilled' ? r.value : null)));
      $('contador').textContent = `Preparando ${audios.length}/${frases.length} frases…`;
    }
    // Deixa de fora as que não baixaram (ex.: sem sinal).
    frases = frases.filter((_, i) => audios[i]);
    audios = audios.filter(Boolean);
    if (!frases.length) throw new Error('nenhum áudio disponível');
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
  pararFundo(); // o load() abaixo descarta o evento "pause", então para o fundo aqui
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
  if (estado.atual) estado.historico = [...estado.historico.slice(-49), estado.atual];
  mostrar(proximaFrase());
  tocarAvulsa();
}

// Voltar: com mais de 3 s da frase já tocados, recomeça a mesma; senão, vai para a anterior.
function voltar() {
  if (estado.sessao) {
    let n = estado.sessao.itens.length;
    let i = indiceNaSessao(player.currentTime);
    let jaTocou = player.currentTime - estado.sessao.itens[i].inicio;
    irPara(jaTocou > 3 ? i : (i - 1 + n) % n);
    return;
  }
  let tocando = player.currentSrc && !player.paused;
  if (tocando && player.currentTime > 3) { player.currentTime = 0; return; }
  let anterior = estado.historico.pop();
  if (anterior && estado.porId.has(anterior.id)) {
    if (estado.atual) estado.baralho.unshift(estado.atual); // o avançar volta a ela depois
    mostrar(estado.porId.get(anterior.id));
  }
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
  estado.historico = [];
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
$('btn-anterior').addEventListener('click', voltar);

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

// ---------- Som de fundo ----------
// Um segundo player, em loop, que acompanha o das frases (toca, pausa e para junto).
let fundo = new Audio();
fundo.loop = true;
fundo.preload = 'none';
let extensaoFundo = fundo.canPlayType('audio/ogg; codecs=opus') ? 'ogg' : 'mp3';
let fadeFundo = null;

function ajustarVolumeFundo(alvo, segundos, depois) {
  clearInterval(fadeFundo);
  let passos = Math.max(1, Math.round(segundos * 10));
  let inicio = fundo.volume;
  let k = 0;
  fadeFundo = setInterval(() => {
    k++;
    fundo.volume = Math.min(1, Math.max(0, inicio + (alvo - inicio) * (k / passos)));
    if (k >= passos) { clearInterval(fadeFundo); depois?.(); }
  }, 100);
}

function tocarFundo() {
  if (!estado.fundo) return;
  let src = new URL(`fundos/${estado.fundo}.${extensaoFundo}`, location.href).href;
  if (fundo.src !== src) {
    fundo.src = src;
    fundo.volume = 0;
    // Guarda o arquivo inteiro no aparelho (o player pede em pedaços, que não ficam guardados).
    if ('caches' in window) caches.open(CACHE_AUDIOS).then(async (c) => { if (!(await c.match(src))) c.add(src); }).catch(() => {});
  }
  if (fundo.paused) fundo.volume = 0;
  fundo.play().catch(() => {});
  ajustarVolumeFundo(estado.volumeFundo, 2);
}

function pararFundo(segundos = 0.6) {
  if (fundo.paused) return;
  ajustarVolumeFundo(0, segundos, () => fundo.pause());
}

player.addEventListener('play', () => {
  tocarFundo();
  atualizarBotaoTocar();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
});
player.addEventListener('pause', () => {
  // Frase avulsa que terminou: o fundo sai devagar; pausa pelo botão: sai rápido.
  pararFundo(player.ended ? 4 : 0.6);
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
  if (estado.fimDoTimer && Date.now() > estado.fimDoTimer) {
    // Fim do timer do Dormir: abaixa frases e fundo devagar (10 s) e então para.
    estado.fimDoTimer = null;
    ajustarVolumeFundo(0, 10);
    let k = 0;
    let fade = setInterval(() => {
      player.volume = Math.max(0, 1 - ++k / 100);
      if (k >= 100) { clearInterval(fade); pararSequencia(); player.volume = 1; }
    }, 100);
  }
});

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => player.play());
  navigator.mediaSession.setActionHandler('pause', () => player.pause());
  navigator.mediaSession.setActionHandler('nexttrack', avancar);
  navigator.mediaSession.setActionHandler('previoustrack', voltar);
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
$('sel-fundo').value = estado.fundo;
$('rng-fundo').value = String(estado.volumeFundo);
$('linha-volume').hidden = !estado.fundo;
$('sel-fundo').addEventListener('change', (e) => {
  estado.fundo = e.target.value;
  guardar('fundo', estado.fundo);
  $('linha-volume').hidden = !estado.fundo;
  if (!estado.fundo) { pararFundo(); return; }
  fundo.pause();
  tocarFundo();
  // Sem frase tocando, é só uma amostra de alguns segundos.
  if (player.paused) setTimeout(() => { if (player.paused) pararFundo(1.5); }, 6000);
});
$('rng-fundo').addEventListener('input', (e) => {
  estado.volumeFundo = Number(e.target.value);
  guardar('volumeFundo', estado.volumeFundo);
  clearInterval(fadeFundo);
  if (!fundo.paused) fundo.volume = estado.volumeFundo;
});

$('sel-timer').addEventListener('change', (e) => { estado.timer = Number(e.target.value); guardar('timer', estado.timer); });

// ---------- Editar pelo app ----------
// O app pede ao GitHub para rodar o workflow "Editar frase", que altera o Notion,
// gera o áudio só dessa frase e republica o app (uns 2 a 3 minutos).
// Enquanto isso, a mudança aparece aqui na hora, marcada como "atualizando".

function modoDaFrase(categorias) {
  if (categorias.includes('Serenidade')) return 'serenidade';
  if (categorias.includes('Motivação')) return 'motivacao';
  if (categorias.includes('Ironia')) return 'ironia';
  if (categorias.includes('Zoação')) return 'zoacao';
  return 'reflexao';
}

let toastTimer;
function avisar(texto) {
  $('toast').textContent = texto;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

async function dispararWorkflow(arquivo, inputs) {
  let res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${arquivo}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${estado.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ ref: 'main', inputs }),
  });
  if (res.ok) return;
  if (res.status === 401) throw new Error('Token inválido ou vencido. Confira em Opções.');
  if (res.status === 403 || res.status === 404) throw new Error('O token não tem permissão. Ele precisa de acesso ao repositório e de "Actions: Read and write".');
  throw new Error(`O GitHub recusou (${res.status}). Tente de novo em instantes.`);
}

let atrasadas = () => estado.pendentes.filter((p) => Date.now() - p.quando > 5 * 60e3);

function guardarPendentes() {
  guardar('pendentes', estado.pendentes);
  let n = estado.pendentes.length;
  let velhas = atrasadas().length;
  $('pendentes').textContent = n
    ? `${n} ${n === 1 ? 'mudança aguardando' : 'mudanças aguardando'} publicação${velhas ? ` (${velhas} há mais de 5 min: talvez não tenha chegado)` : ''}.`
    : '';
  $('btn-reenviar').hidden = !velhas || !estado.token;
}

function inputsDe(p) {
  return {
    acao: p.acao, id: p.id || '', frase: p.frase || '',
    categorias: (p.categorias || []).join(','), autor: p.autor || '', pesada: String(!!p.pesada),
  };
}

// Aplica sobre a lista baixada as edições que ainda não chegaram; descarta as que já chegaram.
function aplicarPendentes() {
  let agora = Date.now();
  estado.pendentes = estado.pendentes.filter((p) => {
    if (agora - p.quando > 2 * 3600e3) return false; // desiste de mostrar depois de 2 h
    let i = estado.frases.findIndex((f) => f.id === p.id);
    if (p.acao === 'excluir') {
      if (i < 0) return false;
      estado.frases.splice(i, 1);
      return true;
    }
    if (p.acao === 'alterar') {
      if (i < 0) return false;
      let f = estado.frases[i];
      if (f.frase === p.frase && f.categorias.join() === p.categorias.join()) return false; // já chegou
      estado.frases[i] = { ...f, frase: p.frase, autor: p.autor || null, categorias: p.categorias, pesada: p.pesada, modo: modoDaFrase(p.categorias), pendente: true };
      return true;
    }
    // adicionar: só aparece quando o áudio existir
    return !estado.frases.some((f) => f.frase === p.frase);
  });
  estado.porId = new Map(estado.frases.map((f) => [f.id, f]));
  guardarPendentes();
}

function abrirEditor(frase) {
  estado.editando = frase || null;
  $('titulo-editor').textContent = frase ? 'Editar frase' : 'Nova frase';
  $('txt-frase').value = frase?.frase || '';
  $('txt-autor').value = frase?.autor || '';
  $('chk-pesada-frase').checked = !!frase?.pesada;
  let marcadas = new Set(frase?.categorias || (['aleatorio', 'favoritas'].includes(estado.modo) ? [] : [{ serenidade: 'Serenidade', motivacao: 'Motivação', ironia: 'Ironia', zoacao: 'Zoação', reflexao: 'Filosófica' }[estado.modo]]));
  $('cats').querySelectorAll('input').forEach((c) => { c.checked = marcadas.has(c.value); });
  $('editor').showModal();
  $('txt-frase').focus();
}

$('cats').append(...CATEGORIAS.map((c) => {
  let l = document.createElement('label');
  l.innerHTML = `<input type="checkbox" value="${c}"> ${c}`;
  return l;
}));

$('btn-adicionar').addEventListener('click', () => abrirEditor(null));
$('btn-editar').addEventListener('click', () => estado.atual && abrirEditor(estado.atual));
$('btn-cancelar').addEventListener('click', () => $('editor').close());

$('form-editor').addEventListener('submit', async (e) => {
  e.preventDefault();
  let texto = $('txt-frase').value.trim();
  let categorias = [...$('cats').querySelectorAll('input:checked')].map((c) => c.value);
  if (!texto) return avisar('Escreva a frase.');
  if (!categorias.length) return avisar('Escolha pelo menos uma categoria.');
  let original = estado.editando;
  let pedido = {
    acao: original ? 'alterar' : 'adicionar',
    id: original?.id || '',
    frase: texto,
    autor: $('txt-autor').value.trim(),
    categorias,
    pesada: $('chk-pesada-frase').checked,
  };
  $('btn-salvar').disabled = true;
  try {
    await dispararWorkflow('editar-frase.yml', {
      acao: pedido.acao, id: pedido.id, frase: pedido.frase,
      categorias: pedido.categorias.join(','), autor: pedido.autor, pesada: String(pedido.pesada),
    });
    estado.pendentes = estado.pendentes.filter((p) => !(p.id && p.id === pedido.id));
    estado.pendentes.push({ ...pedido, quando: Date.now() });
    aplicarPendentes();
    $('editor').close();
    if (original) mostrar(estado.porId.get(original.id));
    avisar(original ? 'Alteração enviada. O áudio novo fica pronto em uns 2 a 3 minutos.' : 'Frase enviada. Ela aparece no app em uns 2 a 3 minutos, já com áudio.');
    vigiarPendentes();
  } catch (erro) {
    avisar(erro.message);
  } finally {
    $('btn-salvar').disabled = false;
  }
});

$('btn-excluir').addEventListener('click', async () => {
  let f = estado.atual;
  if (!f || !confirm(`Excluir esta frase?\n\n"${f.frase.slice(0, 120)}"\n\nEla vai para a lixeira do Notion (dá para restaurar por 30 dias) e o áudio é apagado.`)) return;
  try {
    await dispararWorkflow('editar-frase.yml', { acao: 'excluir', id: f.id, frase: '', categorias: '', autor: '', pesada: 'false' });
    estado.pendentes = estado.pendentes.filter((p) => p.id !== f.id);
    estado.pendentes.push({ acao: 'excluir', id: f.id, quando: Date.now() });
    aplicarPendentes();
    estado.baralho = [];
    if (estado.sessao) avancar(); else mostrar(proximaFrase());
    avisar('Frase excluída. Ela some de vez na próxima publicação, em uns 2 a 3 minutos.');
    vigiarPendentes();
  } catch (erro) {
    avisar(erro.message);
  }
});

$('btn-baixar').addEventListener('click', () => baixarTodas());

$('versao-app').textContent = `Versão do app: ${VERSAO_APP}`;
// Apaga a cópia do app guardada no aparelho (os áudios ficam) e recarrega da internet.
$('btn-forcar').addEventListener('click', async () => {
  try {
    for (let r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await r.unregister();
    for (let nome of await caches.keys()) if (nome !== CACHE_AUDIOS) await caches.delete(nome);
  } catch {}
  location.replace(location.pathname + '?v=' + Date.now());
});

$('btn-reenviar').addEventListener('click', async () => {
  let lista = atrasadas();
  let ok = 0;
  for (let p of lista) {
    try {
      await dispararWorkflow('editar-frase.yml', inputsDe(p));
      p.quando = Date.now();
      ok++;
    } catch (erro) { avisar(erro.message); break; }
  }
  guardarPendentes();
  vigiarPendentes();
  if (ok) avisar(`${ok} ${ok === 1 ? 'mudança reenviada' : 'mudanças reenviadas'}. Em uns 3 minutos devem aparecer.`);
});
$('btn-config').addEventListener('click', () => atualizarStatusOffline());

$('btn-sincronizar').addEventListener('click', async () => {
  try {
    await dispararWorkflow('sincronizar.yml', {});
    avisar('Sincronização iniciada. Os áudios novos aparecem quando ela terminar.');
  } catch (erro) {
    avisar(erro.message);
  }
});

// Modo player (padrão) x modo edição: os botões de editar só aparecem com o modo edição ligado.
function atualizarModoEditor() {
  if (!estado.token) estado.modoEdicao = false;
  document.querySelectorAll('.com-token').forEach((el) => { el.hidden = !estado.token; });
  document.querySelectorAll('.so-editor').forEach((el) => { el.hidden = !estado.modoEdicao; });
  $('btn-modo').setAttribute('aria-pressed', String(!!estado.modoEdicao));
  document.body.classList.toggle('editando', !!estado.modoEdicao);
  mostrar(estado.atual);
}

$('btn-modo').addEventListener('click', () => {
  estado.modoEdicao = !estado.modoEdicao;
  atualizarModoEditor();
  avisar(estado.modoEdicao ? 'Modo edição ligado: ＋ adiciona, ✏️ altera, 🗑️ exclui.' : 'Modo player.');
});

$('txt-token').value = estado.token;
$('txt-token').addEventListener('change', (e) => {
  estado.token = e.target.value.trim();
  guardar('token', estado.token);
  atualizarModoEditor();
  avisar(estado.token ? 'Token guardado neste aparelho. Agora dá para editar as frases.' : 'Token removido.');
});

// Enquanto houver mudança pendente, rebaixa a lista a cada minuto (e ao voltar para o app).
let vigia;
function vigiarPendentes() {
  clearInterval(vigia);
  if (!estado.pendentes.length) return;
  vigia = setInterval(() => { if (document.visibilityState === 'visible') recarregarFrases(); }, 60000);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && estado.pendentes.length) recarregarFrases();
});

async function recarregarFrases() {
  let antes = estado.pendentes.length;
  await carregarFrases();
  if (!estado.sessao && estado.atual) mostrar(estado.porId.get(estado.atual.id) || proximaFrase());
  if (antes && !estado.pendentes.length) { avisar('Pronto: as mudanças já estão no app.'); clearInterval(vigia); }
}

// ---------- Início ----------

async function carregarFrases() {
  try {
    let res = await fetch(`frases.json?t=${Date.now()}`, { cache: 'no-store' });
    estado.frases = await res.json();
  } catch {
    if (!estado.frases.length) estado.frases = [];
  }
  aplicarPendentes();
}

async function iniciar() {
  await carregarFrases();
  atualizarModoEditor();
  try { navigator.storage?.persist?.(); } catch {}
  setTimeout(baixarSeWifi, 3000);
  navigator.connection?.addEventListener?.('change', baixarSeWifi);
  vigiarPendentes();
  if (!estado.frases.length) {
    $('frase').textContent = 'Os áudios ainda estão sendo gerados. Volte daqui a pouco.';
    return;
  }
  escolherModo(estado.modo);
}

if ('serviceWorker' in navigator) {
  // Quando uma versão nova do app assume, recarrega uma vez (se não estiver tocando).
  let tinhaControle = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (tinhaControle && player.paused) location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
}
iniciar();
