#!/usr/bin/env node
// Monta uma faixa contínua por modo (todas as frases + pausas num único MP3).
// Motivo: com a tela desligada, o celular não deixa a página trocar de áudio sozinha,
// mas toca um arquivo longo até o fim sem problema.
// Gera app/faixas/<modo>-<hash>.mp3 e app/faixas/indice.json (onde cada frase começa).
// Roda na publicação do app (pages.yml), com uma ordem sorteada nova a cada dia;
// as faixas não ficam no repositório. Precisa do ffmpeg.

import { readFile, writeFile, mkdir, readdir, unlink, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let exec = promisify(execFile);
let RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let APP = path.join(RAIZ, 'app');
let PASTA = path.join(APP, 'faixas');
let PAUSA_S = Number(process.env.PAUSA_FAIXA || 6);
let MODOS = ['serenidade', 'motivacao', 'reflexao', 'ironia', 'zoacao', 'aleatorio'];
let SEMENTE = process.env.SEMENTE || new Date().toISOString().slice(0, 10); // muda a ordem todo dia

let TAXA = 24000; // amostras por segundo (mono, 16 bits)

// Decodifica para WAV: emendar áudio não comprimido mantém as durações exatas.
// (Emendar MP3 perde alguns centésimos por junção, e o índice ia ficando atrasado.)
async function paraWav(origem, destino) {
  await exec('ffmpeg', ['-y', '-v', 'error', '-i', origem, '-ar', String(TAXA), '-ac', '1', '-c:a', 'pcm_s16le', destino]);
  let { size } = await stat(destino);
  return (size - 44) / 2 / TAXA; // segundos, contados pelas amostras
}

// Embaralhamento estável: a mesma lista de frases sempre gera a mesma ordem.
function embaralhar(lista, semente) {
  let s = parseInt(semente.slice(0, 8), 16) || 1;
  let aleatorio = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let copia = [...lista];
  for (let i = copia.length - 1; i > 0; i--) {
    let j = Math.floor(aleatorio() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}

async function main() {
  let frases = JSON.parse(await readFile(path.join(APP, 'frases.json'), 'utf8'));
  await mkdir(PASTA, { recursive: true });

  let temp = path.join(PASTA, '.temp');
  await mkdir(temp, { recursive: true });
  let silencio = path.join(temp, 'silencio.wav');
  await exec('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `anullsrc=r=${TAXA}:cl=mono`, '-t', String(PAUSA_S), '-c:a', 'pcm_s16le', silencio]);
  let wavs = new Map(); // cada frase é decodificada uma vez só, mesmo aparecendo em duas faixas

  let indice = {};
  for (let modo of MODOS) {
    // Pesadas ficam fora das faixas (o app só as mostra quando você pede).
    let doModo = frases.filter((f) => (modo === 'aleatorio' || f.modo === modo) && !f.pesada);
    if (!doModo.length) continue;
    let hash = createHash('sha1').update(doModo.map((f) => f.audio).sort().join('|') + PAUSA_S + SEMENTE).digest('hex').slice(0, 8);
    let arquivo = `${modo}-${hash}.mp3`;

    let ordem = embaralhar(doModo, hash);
    let lista = [];
    let itens = [];
    let t = 0;
    for (let f of ordem) {
      if (!wavs.has(f.audio)) {
        let wav = path.join(temp, f.audio.replace(/\.\w+$/, '.wav'));
        wavs.set(f.audio, { wav, duracao: await paraWav(path.join(APP, 'audios', f.audio), wav) });
      }
      let { wav, duracao } = wavs.get(f.audio);
      itens.push({ id: f.id, inicio: Number(t.toFixed(2)) });
      lista.push(`file '${wav}'`, `file '${silencio}'`);
      t += duracao + PAUSA_S;
    }
    let listaPath = path.join(PASTA, '.lista.txt');
    await writeFile(listaPath, lista.join('\n'));
    await exec('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listaPath,
      '-c:a', 'libmp3lame', '-b:a', '64k', '-ar', '24000', '-ac', '1', path.join(PASTA, arquivo)]);
    await unlink(listaPath);
    indice[modo] = { arquivo, duracao: Number(t.toFixed(2)), itens };
    console.log(`${modo}: ${ordem.length} frases, ${(t / 60).toFixed(1)} min`);
  }
  await rm(temp, { recursive: true, force: true });
  await writeFile(path.join(PASTA, 'indice.json'), JSON.stringify(indice) + '\n');

  // Remove faixas antigas.
  let usados = new Set(Object.values(indice).map((m) => m.arquivo));
  for (let arq of await readdir(PASTA)) {
    if (arq.endsWith('.mp3') && !usados.has(arq)) await unlink(path.join(PASTA, arq));
  }
}

main().catch((erro) => { console.error(erro.message); process.exit(1); });
