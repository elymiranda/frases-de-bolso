#!/usr/bin/env node
// Sincroniza a base "Frases classificadas" do Notion com o app:
//   1. lê todas as frases do Notion;
//   2. gera no Gemini o áudio das que ainda não têm (ou que estão marcadas como "Nova");
//   3. desmarca "Nova" no Notion depois que o áudio fica pronto;
//   4. escreve app/frases.json e apaga áudios de frases que saíram da base.
// Roda sozinho no GitHub Actions (.github/workflows/sincronizar.yml), mas também funciona local:
//   NOTION_TOKEN=... GEMINI_API_KEY=... node scripts/sincronizar.mjs
// Sem dependências: só Node 20+ (e ffmpeg, se quiser MP3; sem ele, salva WAV).

import { readFile, writeFile, mkdir, readdir, access, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import readline from 'node:readline';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let exec = promisify(execFile);
let RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let PASTA_AUDIOS = path.join(RAIZ, 'app', 'audios');
let ARQUIVO_FRASES = path.join(RAIZ, 'app', 'frases.json');

let NOTION_TOKEN = process.env.NOTION_TOKEN;
let NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID || '43b710edcde381f0a5b6f7d609422580';
let GEMINI_API_KEY = process.env.GEMINI_API_KEY;
let MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts';
let DELAY_MS = Number(process.env.DELAY_MS || 7000); // nível pago 1: 10 pedidos por minuto
let MAX_POR_EXECUCAO = Number(process.env.MAX_POR_EXECUCAO || 10); // ritmo modesto: até 10 pedidos por execução (o limite do Gemini é ~100/dia)
// Após uma edição pelo app, gera só as marcadas como "Nova" (rápido); o resto fica para a sincronização diária.
let SOMENTE_NOVAS = process.env.SOMENTE_NOVAS === '1';
// O Gemini às vezes corta a última palavra. Depois de gerar, o áudio é "escutado" (Whisper, scripts/conferir.py)
// para ver se a última palavra foi dita; se não foi, pede de novo. Sem Python/Whisper, gera sem conferir.
let TENTATIVAS_CORTE = 3;
let MODELO_WHISPER = process.env.MODELO_WHISPER || 'small';
// Áudios já conferidos (ou regravados) por causa de final cortado, para não regravar em loop.
let ARQUIVO_CONFERIDOS = path.join(RAIZ, 'scripts', 'finais-conferidos.json');

// Ordem de geração: primeiro as marcadas como "Nova", depois por modo, nesta ordem.
let PRIORIDADE = ['serenidade', 'motivacao', 'reflexao', 'ironia', 'zoacao'];

// Uma voz só (a Alnilam, escolhida no teste); o que muda entre os modos é a interpretação.
let VOZ = process.env.GEMINI_VOZ || 'Charon';
// Muda quando a voz ou o jeito de ler mudam: os áudios passam a ser regravados aos poucos
// (cada frase segue com o áudio antigo até o novo ficar pronto).
let VERSAO_VOZ = 'charon-neutra-1';
// Leitura serena, neutra e direta em todos os modos (sem sorrir, rir ou dramatizar).
let NEUTRA = 'Leia de forma serena, neutra e direta, como um narrador tranquilo. Ritmo calmo e constante, '
  + 'sem emoção exagerada, sem sorrir, sem rir e sem dramatizar. Apenas diga o texto com clareza e naturalidade.';
let ESTILOS = {
  serenidade: NEUTRA + ' Fale um pouco mais devagar e mais baixo, com suavidade.',
  motivacao: NEUTRA,
  ironia: NEUTRA,
  zoacao: NEUTRA,
  reflexao: NEUTRA,
};

function escolherModo(categorias) {
  if (categorias.includes('Serenidade')) return 'serenidade';
  if (categorias.includes('Motivação')) return 'motivacao';
  if (categorias.includes('Ironia')) return 'ironia';
  if (categorias.includes('Zoação')) return 'zoacao';
  return 'reflexao';
}

// O nome do arquivo vem do texto: se a frase for editada no Notion, ganha áudio novo.
function nomeArquivo(frase, versao = '') {
  let base = frase
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    .slice(0, 50).replace(/-$/, '');
  let hash = createHash('sha1').update(versao ? `${versao}|${frase}` : frase).digest('hex').slice(0, 6);
  return `${base || 'frase'}-${hash}`;
}

let esperar = (ms) => new Promise((r) => setTimeout(r, ms));
let existe = (p) => access(p).then(() => true, () => false);

// ---------- Notion ----------

async function notion(metodo, rota, corpo) {
  let res = await fetch(`https://api.notion.com/v1/${rota}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  let json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Notion ${res.status}: ${json.message || 'erro desconhecido'}`);
  return json;
}

let texto = (prop) => (prop?.title || prop?.rich_text || []).map((t) => t.plain_text).join('').trim();

async function lerFrasesDoNotion() {
  let paginas = [];
  let cursor;
  do {
    let r = await notion('POST', `databases/${NOTION_DATABASE_ID}/query`, { page_size: 100, start_cursor: cursor });
    paginas.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);

  return paginas.map((p) => {
    let props = p.properties;
    let categorias = (props['Categorias']?.multi_select || []).map((o) => o.name);
    return {
      id: p.id,
      frase: texto(props['Frase']),
      autor: texto(props['Autor']) || null,
      categorias,
      pesada: !!props['Pesada']?.checkbox,
      favorita: !!props['Favorita']?.checkbox,
      nova: !!props['Nova']?.checkbox,
    };
  });
}

// ---------- Gemini TTS ----------

let formato = 'atual'; // vira 'legado' sozinho se a API recusar o formato atual

// Reticências no fim pedem uma pausa depois da última palavra.
let comPausaFinal = (frase) => `${frase.trim().replace(/[.…]+$/, '')}…`;

function corpoRequisicao(frase, estilo) {
  if (formato === 'atual') {
    return {
      contents: [{ role: 'user', parts: [{ text: comPausaFinal(frase), speech_metadata: { style: estilo } }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: VOZ } } },
    };
  }
  return {
    contents: [{ role: 'user', parts: [{ text: `${estilo}\nLeia em português do Brasil, exatamente, o texto a seguir:\n${comPausaFinal(frase)}` }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOZ } } } },
  };
}

async function chamarGemini(frase, estilo) {
  let res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
    body: JSON.stringify(corpoRequisicao(frase, estilo)),
  });
  let json = await res.json().catch(() => ({}));
  if (!res.ok) {
    let erro = new Error(json?.error?.message || `HTTP ${res.status}`);
    erro.status = res.status;
    throw erro;
  }
  let candidato = json?.candidates?.[0];
  // A resposta pode vir em mais de um pedaço de áudio: junta todos.
  let pedacos = (candidato?.content?.parts || [])
    .map((p) => p.inlineData?.data || p.inline_data?.data)
    .filter(Boolean)
    .map((d) => pcmDe(Buffer.from(d, 'base64')));
  if (!pedacos.length) throw new Error('A resposta veio sem áudio: ' + JSON.stringify(json).slice(0, 300));
  return { pcm: Buffer.concat(pedacos), fim: candidato?.finishReason || '' };
}

// Devolve só as amostras PCM (tira o cabeçalho, se vier em WAV).
function pcmDe(buf) {
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return buf;
  let i = 12;
  while (i + 8 <= buf.length) {
    let id = buf.subarray(i, i + 4).toString('ascii');
    let tam = buf.readUInt32LE(i + 4);
    if (id === 'data') return buf.subarray(i + 8, i + 8 + tam);
    i += 8 + tam + (tam % 2);
  }
  return buf.subarray(44);
}

let pedidos = 0; // pedidos ao Gemini nesta execução (o limite diário conta pedidos, não frases)

// Gera o áudio (e grava em `destino`); se a última palavra não foi dita, tenta de novo.
async function gerarConferido(f, destino, salvar) {
  let ultimo = null;
  for (let t = 1; t <= TENTATIVAS_CORTE; t++) {
    let r = await pedirAudio(f.frase, ESTILOS[f.modo]);
    await salvar(garantirWav(r.pcm));
    let c = await conferir(destino, f.frase);
    if (c.ok) return true;
    ultimo = c.ouvido;
    console.log(`   final cortado (ouvi: "…${(c.ouvido || '').slice(-50)}"); pedindo de novo`);
    if (pedidos >= MAX_POR_EXECUCAO) break;
    await esperar(DELAY_MS);
  }
  console.log(`   continua cortado depois de ${TENTATIVAS_CORTE} tentativas; fica o último (ouvi: "…${(ultimo || '').slice(-50)}")`);
  return false;
}

async function pedirAudio(frase, estilo) {
  for (let tentativa = 1; ; tentativa++) {
    try {
      pedidos++;
      return await chamarGemini(frase, estilo);
    } catch (erro) {
      if (erro.status === 400 && formato === 'atual') {
        console.log('   (a API recusou o formato atual; usando o formato antigo)');
        formato = 'legado';
        continue;
      }
      if (erro.status === 429 && /per day|daily|PerDay/i.test(erro.message)) {
        erro.cotaDiaria = true;
        throw erro;
      }
      let temporario = [429, 500, 502, 503, 504].includes(erro.status);
      if (!temporario || tentativa >= 5) throw erro;
      let pausa = 15000 * 2 ** (tentativa - 1);
      console.log(`   limite ou instabilidade (${erro.status}); nova tentativa em ${pausa / 1000}s`);
      await esperar(pausa);
    }
  }
}

// Modelos novos devolvem WAV; os antigos, PCM cru (24 kHz, mono, 16 bits).
function garantirWav(buf) {
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF') return buf;
  let cab = Buffer.alloc(44);
  cab.write('RIFF', 0); cab.writeUInt32LE(36 + buf.length, 4); cab.write('WAVE', 8);
  cab.write('fmt ', 12); cab.writeUInt32LE(16, 16); cab.writeUInt16LE(1, 20);
  cab.writeUInt16LE(1, 22); cab.writeUInt32LE(24000, 24); cab.writeUInt32LE(48000, 28);
  cab.writeUInt16LE(2, 32); cab.writeUInt16LE(16, 34); cab.write('data', 36); cab.writeUInt32LE(buf.length, 40);
  return Buffer.concat([cab, buf]);
}

// ---------- Conferência (Whisper) ----------

let conferidor = null;
async function iniciarConferidor() {
  let proc = spawn('python3', [path.join(RAIZ, 'scripts', 'conferir.py'), MODELO_WHISPER], { stdio: ['pipe', 'pipe', 'inherit'] });
  let linhas = readline.createInterface({ input: proc.stdout });
  let fila = [];
  let pronto = new Promise((ok, falha) => {
    proc.on('error', falha);
    proc.on('exit', (c) => { falha(new Error(`conferidor saiu (${c})`)); fila.splice(0).forEach((f) => f.falha(new Error('conferidor saiu'))); });
    linhas.once('line', () => ok());
  });
  linhas.on('line', (l) => { let r = JSON.parse(l); if (!r.pronto) fila.shift()?.ok(r); });
  await pronto;
  conferidor = {
    conferir: (arquivo, texto) => new Promise((ok, falha) => { fila.push({ ok, falha }); proc.stdin.write(JSON.stringify({ arquivo, texto }) + '\n'); }),
    fechar: () => proc.stdin.end(),
  };
}

async function conferir(arquivo, texto) {
  if (!conferidor) return { ok: true };
  try { return await conferidor.conferir(arquivo, texto); } catch { return { ok: true }; }
}

// ---------- Principal ----------

async function main() {
  if (!NOTION_TOKEN || !GEMINI_API_KEY) {
    console.error('Faltam as chaves: defina NOTION_TOKEN e GEMINI_API_KEY (no GitHub, em Settings > Secrets > Actions).');
    process.exit(1);
  }
  let temFfmpeg = await exec('ffmpeg', ['-version']).then(() => true, () => false);
  let ext = temFfmpeg ? 'mp3' : 'wav';
  await mkdir(PASTA_AUDIOS, { recursive: true });

  let todas = await lerFrasesDoNotion();
  let validas = todas
    .filter((f) => f.frase && f.categorias.length && !f.categorias.includes('Revisar') && !/https?:\/\//.test(f.frase))
    .map((f) => ({
      ...f,
      modo: escolherModo(f.categorias),
      audio: `${nomeArquivo(f.frase, VERSAO_VOZ)}.${ext}`, // áudio na voz atual
      antigo: `${nomeArquivo(f.frase)}.${ext}`, // áudio da voz anterior (Alnilam), enquanto não for regravado
    }));
  console.log(`${todas.length} frases no Notion, ${validas.length} entram no app.`);

  let conferidos = new Set(JSON.parse(await readFile(ARQUIVO_CONFERIDOS, 'utf8').catch(() => '[]')));
  await iniciarConferidor().then(
    () => console.log('Conferência de final cortado: ligada.'),
    () => console.log('Conferência de final cortado: desligada (sem Python/faster-whisper).'),
  );
  let pendentes = [];
  let aConferir = [];
  let aMigrar = 0;
  for (let f of validas) {
    let tem = await existe(path.join(PASTA_AUDIOS, f.audio));
    f.temAntigo = !tem && (await existe(path.join(PASTA_AUDIOS, f.antigo)));
    if (f.nova || (!SOMENTE_NOVAS && !tem)) {
      if (!f.nova && f.temAntigo) { f.migrar = true; aMigrar++; }
      pendentes.push(f);
    } else if (tem && !SOMENTE_NOVAS && conferidor && !conferidos.has(f.audio)) aConferir.push(f);
  }
  if (aMigrar) console.log(`${aMigrar} frases ainda estão na voz anterior e vão ser regravadas aos poucos.`);
  // Áudios antigos ainda não conferidos: os cortados entram na fila para regravar (uma vez só).
  if (aConferir.length) {
    console.log(`Conferindo ${aConferir.length} áudios já existentes…`);
    let cortadas = 0;
    for (let f of aConferir) {
      let c = await conferir(path.join(PASTA_AUDIOS, f.audio), f.frase);
      if (c.erro) continue; // não deu para conferir: tenta de novo na próxima
      if (c.ok) conferidos.add(f.audio);
      else { f.regravar = true; pendentes.push(f); cortadas++; console.log(`   cortado: "${f.frase.slice(-40)}" → ouvi "…${(c.ouvido || '').slice(-40)}"`); }
    }
    console.log(`${cortadas} de ${aConferir.length} estão com o final cortado e vão ser regravados.`);
  }
  // Ordem: "Nova", cortadas, sem áudio nenhum, e por último as que só trocam de voz (por modo).
  pendentes.sort((a, b) => (b.nova - a.nova) || ((b.regravar || 0) - (a.regravar || 0))
    || ((a.migrar || 0) - (b.migrar || 0)) || (PRIORIDADE.indexOf(a.modo) - PRIORIDADE.indexOf(b.modo)));
  console.log(`${pendentes.length} precisam de áudio${pendentes.length > MAX_POR_EXECUCAO ? ` (faço ${MAX_POR_EXECUCAO} agora, o resto na próxima)` : ''}.\n`);

  let geradas = 0, falhas = 0;
  for (let [i, f] of pendentes.entries()) {
    if (pedidos >= MAX_POR_EXECUCAO) { console.log(`\nLimite de ${MAX_POR_EXECUCAO} pedidos nesta execução; o resto fica para a próxima.`); break; }
    console.log(`[${i + 1}/${pendentes.length}]${f.regravar ? ' (regravando)' : f.migrar ? ' (voz nova)' : ''} (${f.modo}) ${f.frase.slice(0, 70)}`);
    try {
      let destino = path.join(PASTA_AUDIOS, f.audio);
      let salvar = async (wav) => {
        if (!temFfmpeg) return writeFile(destino, wav);
        let temp = `${destino}.tmp.wav`;
        await writeFile(temp, wav);
        // Meio segundo de silêncio no início: sem ele, celulares e fones Bluetooth costumam engolir a primeira sílaba.
        await exec('ffmpeg', ['-y', '-loglevel', 'error', '-i', temp, '-af', 'adelay=500:all=1,apad=pad_dur=0.3', '-ac', '1', '-b:a', '64k', destino]);
        await unlink(temp);
      };
      await gerarConferido(f, destino, salvar);
      if (f.nova) await notion('PATCH', `pages/${f.id}`, { properties: { Nova: { checkbox: false } } });
      conferidos.add(f.audio);
      geradas++;
    } catch (erro) {
      if (erro.cotaDiaria) {
        console.log(`\nA cota diária do Gemini acabou (${erro.message.slice(0, 160)}). As que faltam saem na próxima execução.`);
        break;
      }
      console.log(`   falhou: ${erro.message}`);
      falhas++;
    }
    await esperar(DELAY_MS);
  }

  // O app só lista frases que já têm áudio (o novo; enquanto não houver, o da voz anterior).
  let noApp = [];
  let usados = new Set(validas.map((f) => f.audio));
  for (let f of validas) {
    let audio = (await existe(path.join(PASTA_AUDIOS, f.audio))) ? f.audio
      : (await existe(path.join(PASTA_AUDIOS, f.antigo))) ? f.antigo : null;
    if (!audio) continue;
    usados.add(audio);
    noApp.push({ id: f.id, frase: f.frase, autor: f.autor, categorias: f.categorias, modo: f.modo, pesada: f.pesada, favorita: f.favorita, audio });
  }
  await writeFile(ARQUIVO_FRASES, JSON.stringify(noApp, null, 1) + '\n');

  // Áudios de frases apagadas/editadas no Notion, e os da voz anterior já substituídos, saem do repositório.
  let removidos = 0;
  for (let arq of await readdir(PASTA_AUDIOS)) {
    if (/\.(mp3|wav)$/.test(arq) && !usados.has(arq)) { await unlink(path.join(PASTA_AUDIOS, arq)); removidos++; }
  }

  conferidor?.fechar();
  await writeFile(ARQUIVO_CONFERIDOS, JSON.stringify([...conferidos].filter((a) => usados.has(a)).sort(), null, 1) + '\n');

  console.log(`\nPronto: ${geradas} áudios gerados, ${falhas} falhas, ${removidos} removidos. O app tem ${noApp.length} frases.`);
}

main().catch((erro) => { console.error(erro.message); process.exit(1); });
