#!/usr/bin/env node
// Aplica no Notion uma edição feita pelo app (via workflow "Editar frase").
// O áudio é gerado ou apagado na próxima sincronização (scripts/sincronizar.mjs):
//   adicionar -> cria a frase marcada como "Nova"
//   alterar   -> muda o texto (e categorias/autor/pesada) e marca "Nova"
//   excluir   -> manda a frase para a lixeira do Notion (dá para restaurar por 30 dias)
// Os dados chegam por variáveis de ambiente (nunca interpolados no shell).

let NOTION_TOKEN = process.env.NOTION_TOKEN;
let NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID || '43b710edcde381f0a5b6f7d609422580';
let CATEGORIAS = ['Serenidade', 'Motivação', 'Filosófica', 'Trabalho', 'Finanças', 'Política', 'Convivência', 'Ironia', 'Zoação', 'Revisar'];

let acao = (process.env.ACAO || '').trim();
let id = (process.env.ID || '').trim();
let frase = (process.env.FRASE || '').trim();
let autor = (process.env.AUTOR || '').trim();
let pesada = /^(true|sim|1)$/i.test(process.env.PESADA || '');
let categorias = (process.env.CATEGORIAS || '').split(',').map((c) => c.trim()).filter(Boolean);

function falhar(msg) { console.error(msg); process.exit(1); }

async function notion(metodo, rota, corpo) {
  let res = await fetch(`https://api.notion.com/v1/${rota}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${NOTION_TOKEN}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  let json = await res.json().catch(() => ({}));
  if (!res.ok) falhar(`Notion ${res.status}: ${json.message || 'erro desconhecido'}`);
  return json;
}

let rich = (texto) => [{ type: 'text', text: { content: texto.slice(0, 2000) } }];

function propriedades({ comTexto }) {
  let props = {};
  if (comTexto) props.Frase = { title: rich(frase) };
  if (categorias.length) props.Categorias = { multi_select: categorias.map((name) => ({ name })) };
  props.Autor = { rich_text: autor ? rich(autor) : [] };
  props.Pesada = { checkbox: pesada };
  props.Nova = { checkbox: true };
  return props;
}

async function main() {
  if (!NOTION_TOKEN) falhar('Falta o secret NOTION_TOKEN.');
  if (!['adicionar', 'alterar', 'excluir'].includes(acao)) falhar(`Ação inválida: "${acao}".`);
  let invalidas = categorias.filter((c) => !CATEGORIAS.includes(c));
  if (invalidas.length) falhar(`Categorias desconhecidas: ${invalidas.join(', ')}`);
  if (acao !== 'adicionar' && !/^[0-9a-f-]{32,36}$/i.test(id)) falhar('Faltou o id da frase.');
  if (acao !== 'excluir' && !frase) falhar('O texto da frase está vazio.');
  if (acao === 'adicionar' && !categorias.length) falhar('Escolha pelo menos uma categoria.');

  if (acao === 'adicionar') {
    let p = await notion('POST', 'pages', { parent: { database_id: NOTION_DATABASE_ID }, properties: propriedades({ comTexto: true }) });
    console.log(`Frase criada no Notion (${p.id}). O áudio sai na próxima sincronização.`);
  } else if (acao === 'alterar') {
    await notion('PATCH', `pages/${id}`, { properties: propriedades({ comTexto: true }) });
    console.log('Frase alterada no Notion. O áudio novo sai na próxima sincronização.');
  } else {
    await notion('PATCH', `pages/${id}`, { archived: true });
    console.log('Frase enviada para a lixeira do Notion. O áudio é apagado na próxima sincronização.');
  }
}

main().catch((e) => falhar(e.message));
