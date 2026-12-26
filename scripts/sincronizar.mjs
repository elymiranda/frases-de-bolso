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
import { execFile } from 'node:child_process';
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
let MAX_POR_EXECUCAO = Number(process.env.MAX_POR_EXECUCAO || 95); // nível pago 1: 100 pedidos por dia
// Após uma edição pelo app, gera só as marcadas como "Nova" (rápido); o resto fica para a sincronização diária.
let SOMENTE_NOVAS = process.env.SOMENTE_NOVAS === '1';

// Ordem de geração: primeiro as marcadas como "Nova", depois por modo, nesta ordem.
let PRIORIDADE = ['serenidade', 'motivacao', 'reflexao', 'ironia', 'zoacao'];

// Uma voz só (a Alnilam, escolhida no teste); o que muda entre os modos é a interpretação.
let VOZ = process.env.GEMINI_VOZ || 'Alnilam';
let ESTILOS = {
  serenidade: 'Voz suave e acolhedora, ritmo lento, com pausas naturais, quase sussurrando, como quem fala com alguém que está pegando no sono.',
  motivacao: 'Voz firme e confiante, com energia contida e sem exagero, como um conselho sincero de um amigo no começo do dia.',
  ironia: 'Tom seco e irônico, levemente debochado, com uma pequena pausa antes do final para a ironia aparecer. Nada de leitura neutra.',
  zoacao: 'Tom descontraído e brincalhão, como quem conta uma piada para os amigos no bar, segurando o riso.',
  reflexao: 'Voz calma e pensativa, ritmo pausado, como quem compartilha uma reflexão em voz alta.',
};

function escolherModo(categorias) {
  if (categorias.includes('Serenidade')) return 'serenidade';
  if (categorias.includes('Motivação')) return 'motivacao';
  if (categorias.includes('Ironia')) return 'ironia';
  if (categorias.includes('Zoação')) return 'zoacao';
  return 'reflexao';
}

// O nome do arquivo vem do texto: se a frase for editada no Notion, ganha áudio novo.
function nomeArquivo(frase) {
  let base = frase
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    .slice(0, 50).replace(/-$/, '');
  let hash = createHash('sha1').update(frase).digest('hex').slice(0, 6);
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

function corpoRequisicao(frase, estilo) {
  if (formato === 'atual') {
    return {
      contents: [{ role: 'user', parts: [{ text: frase, speech_metadata: { style: estilo } }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: VOZ } } },
    };
  }
  return {
    contents: [{ role: 'user', parts: [{ text: `${estilo}\nLeia em português do Brasil, exatamente, o texto a seguir:\n${frase}` }] }],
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
  let parte = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData || p.inline_data);
  let dados = parte?.inlineData?.data || parte?.inline_data?.data;
  if (!dados) throw new Error('A resposta veio sem áudio: ' + JSON.stringify(json).slice(0, 300));
  return Buffer.from(dados, 'base64');
}

async function sintetizar(frase, estilo) {
  for (let tentativa = 1; ; tentativa++) {
    try {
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
    .map((f) => ({ ...f, modo: escolherModo(f.categorias), audio: `${nomeArquivo(f.frase)}.${ext}` }));
  console.log(`${todas.length} frases no Notion, ${validas.length} entram no app.`);

  let pendentes = [];
  for (let f of validas) {
    if (f.nova || (!SOMENTE_NOVAS && !(await existe(path.join(PASTA_AUDIOS, f.audio))))) pendentes.push(f);
  }
  pendentes.sort((a, b) => (b.nova - a.nova) || (PRIORIDADE.indexOf(a.modo) - PRIORIDADE.indexOf(b.modo)));
  console.log(`${pendentes.length} precisam de áudio${pendentes.length > MAX_POR_EXECUCAO ? ` (faço ${MAX_POR_EXECUCAO} agora, o resto na próxima)` : ''}.\n`);

  let geradas = 0, falhas = 0;
  for (let [i, f] of pendentes.slice(0, MAX_POR_EXECUCAO).entries()) {
    console.log(`[${i + 1}/${Math.min(pendentes.length, MAX_POR_EXECUCAO)}] (${f.modo}) ${f.frase.slice(0, 70)}`);
    try {
      let wav = garantirWav(await sintetizar(f.frase, ESTILOS[f.modo]));
      let destino = path.join(PASTA_AUDIOS, f.audio);
      if (temFfmpeg) {
        let temp = `${destino}.tmp.wav`;
        await writeFile(temp, wav);
        // Meio segundo de silêncio no início: sem ele, celulares e fones Bluetooth costumam engolir a primeira sílaba.
        await exec('ffmpeg', ['-y', '-loglevel', 'error', '-i', temp, '-af', 'adelay=500:all=1,apad=pad_dur=0.3', '-ac', '1', '-b:a', '64k', destino]);
        await unlink(temp);
      } else {
        await writeFile(destino, wav);
      }
      if (f.nova) await notion('PATCH', `pages/${f.id}`, { properties: { Nova: { checkbox: false } } });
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

  // O app só lista frases que já têm áudio.
  let noApp = [];
  for (let f of validas) {
    if (await existe(path.join(PASTA_AUDIOS, f.audio))) {
      noApp.push({ id: f.id, frase: f.frase, autor: f.autor, categorias: f.categorias, modo: f.modo, pesada: f.pesada, favorita: f.favorita, audio: f.audio });
    }
  }
  await writeFile(ARQUIVO_FRASES, JSON.stringify(noApp, null, 1) + '\n');

  // Áudios de frases apagadas ou editadas no Notion saem do repositório.
  let usados = new Set(validas.map((f) => f.audio));
  let removidos = 0;
  for (let arq of await readdir(PASTA_AUDIOS)) {
    if (/\.(mp3|wav)$/.test(arq) && !usados.has(arq)) { await unlink(path.join(PASTA_AUDIOS, arq)); removidos++; }
  }

  console.log(`\nPronto: ${geradas} áudios gerados, ${falhas} falhas, ${removidos} removidos. O app tem ${noApp.length} frases.`);
}

main().catch((erro) => { console.error(erro.message); process.exit(1); });
