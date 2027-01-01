// Gera amostras de voz para comparar antes de regravar tudo: mesmas frases, várias vozes,
// com a instrução de leitura neutra. Saída: app/amostras/ (mp3 + index.html).
import { writeFile, mkdir, unlink, copyFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';

let exec = promisify(execFile);
let KEY = process.env.GEMINI_API_KEY;
let MODEL = process.env.GEMINI_MODELO || 'gemini-3.8-flash-tts';
let PASTA = 'app/amostras';

let ESTILO = 'Leia de forma serena, neutra e direta, como um narrador tranquilo. Ritmo calmo e constante, '
  + 'sem emoção exagerada, sem sorrir, sem rir e sem dramatizar. Apenas diga o texto com clareza e naturalidade.';

let VOZES = [
  ['Alnilam', 'a voz atual, com a leitura nova'],
  ['Achernar', 'suave'],
  ['Vindemiatrix', 'gentil'],
  ['Schedar', 'equilibrada'],
  ['Algieba', 'macia'],
  ['Charon', 'informativa, mais grave'],
];
let FRASES = [
  'É notável a vantagem que nós temos ao procurar não ser estúpidos, ao invés de tentar ser muito inteligentes.',
  'Tudo que parece pirâmide é pirâmide, especialmente se você precisa explicar que não é pirâmide',
];

let esperar = (ms) => new Promise((r) => setTimeout(r, ms));
let comPausaFinal = (f) => `${f.trim().replace(/[.…]+$/, '')}…`;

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

async function gerar(frase, voz, legado) {
  let corpo = legado
    ? {
        contents: [{ role: 'user', parts: [{ text: `${ESTILO}\nLeia em português do Brasil, exatamente, o texto a seguir:\n${comPausaFinal(frase)}` }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voz } } } },
      }
    : {
        contents: [{ role: 'user', parts: [{ text: comPausaFinal(frase), speech_metadata: { style: ESTILO } }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: voz } } },
      };
  let res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify(corpo),
  });
  let json = await res.json();
  if (!res.ok) {
    if (!legado && res.status === 400) return gerar(frase, voz, true);
    throw new Error(`${res.status}: ${json?.error?.message}`);
  }
  let partes = (json.candidates?.[0]?.content?.parts || []).map((p) => p.inlineData?.data || p.inline_data?.data).filter(Boolean);
  return Buffer.concat(partes.map((d) => pcmDe(Buffer.from(d, 'base64'))));
}

let slug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);

await mkdir(PASTA, { recursive: true });
let linhas = [];
for (let [n, frase] of FRASES.entries()) {
  let itens = [];
  // A versão de hoje, para comparar
  let atual = JSON.parse(readFileSync('app/frases.json', 'utf8')).find((f) => f.frase === frase);
  if (atual) {
    await copyFile(`app/audios/${atual.audio}`, `${PASTA}/atual-${n}.mp3`);
    itens.push(`<li><b>Como está hoje</b> (Alnilam, leitura antiga)<audio controls preload="none" src="atual-${n}.mp3"></audio></li>`);
  }
  for (let [voz, desc] of VOZES) {
    let nome = `${slug(voz)}-${n}.mp3`;
    try {
      let pcm = await gerar(frase, voz);
      let temp = `${PASTA}/temp.raw`;
      await writeFile(temp, pcm);
      await exec('ffmpeg', ['-y', '-loglevel', 'error', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', temp,
        '-af', 'adelay=500:all=1,apad=pad_dur=0.3', '-b:a', '64k', `${PASTA}/${nome}`]);
      await unlink(temp);
      console.log(`ok: ${voz} / frase ${n + 1}`);
      itens.push(`<li><b>${voz}</b> (${desc})<audio controls preload="none" src="${nome}"></audio></li>`);
    } catch (e) {
      console.log(`falhou: ${voz} / frase ${n + 1}: ${e.message}`);
      itens.push(`<li><b>${voz}</b>: não gerou (${e.message.slice(0, 80)})</li>`);
    }
    await esperar(7000);
  }
  linhas.push(`<h2>Frase ${n + 1}</h2><p class="f">“${frase}”</p><ul>${itens.join('')}</ul>`);
}

await writeFile(`${PASTA}/index.html`, `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Amostras de voz</title><style>
body{font-family:Georgia,serif;background:#15161b;color:#e8e4da;max-width:640px;margin:0 auto;padding:20px}
h1{font-weight:normal}h2{font-weight:normal;color:#e6b66d;margin-top:32px}.f{font-style:italic;opacity:.85}
ul{list-style:none;padding:0}li{background:#1f2029;border-radius:14px;padding:12px 14px;margin:10px 0}
audio{display:block;width:100%;margin-top:8px}p.n{opacity:.7;font-size:.9em}
</style></head><body><h1>Amostras de voz</h1>
<p class="n">Leitura nova para todas: serena, neutra e direta, sem sorrir nem dramatizar. Diga qual voz prefere.</p>
${linhas.join('\n')}</body></html>`);
