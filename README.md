# Frases de bolso

Minhas frases do Notion com voz, separadas por momento: 🌙 Dormir, ☀️ Começar o dia, 🎭 Alfinetar, 😂 Rir e 🧠 Refletir.

## Como adicionar frases

1. Na base **Frases classificadas** do Notion, crie a frase e escolha as categorias.
2. Marque **Nova**.
3. Pronto. Todo dia às 06:17 a automação gera o áudio, desmarca "Nova" e publica o app.
   Com pressa? Em **Actions → Sincronizar frases do Notion → Run workflow**.

Outros casos:
- **Editou o texto** de uma frase: ela ganha áudio novo sozinha.
- **Quer refazer o áudio** sem mudar o texto: marque **Nova** de novo.
- **Apagou uma frase** ou marcou **Revisar**: ela sai do app e o áudio é apagado.
- **Frases com link** (http...) ficam de fora, porque não dá para ler em voz alta.

## Configuração (uma vez só)

### 1. Chaves no GitHub
Em **Settings → Secrets and variables → Actions → New repository secret**, crie:

| Nome | Valor |
|---|---|
| `GEMINI_API_KEY` | a chave do Google AI Studio |
| `NOTION_TOKEN` | o token da integração do Notion (passo 2) |

### 2. Integração do Notion
1. Acesse https://www.notion.so/profile/integrations e crie uma integração interna, chamada "Frases de bolso".
2. Em *Capabilities*, deixe ler e **atualizar** conteúdo. Copie o token (`ntn_...`) para o secret `NOTION_TOKEN`.
3. No Notion, abra a base **Frases classificadas** → `•••` → *Conexões* → adicione "Frases de bolso".

### 3. Primeira geração
Em **Actions → Sincronizar frases do Notion → Run workflow**. Cada execução gera até 300 áudios; se a cota gratuita do Gemini acabar, o resto sai na execução do dia seguinte.

### 4. Publicar o app (Cloudflare Pages + Access)
1. Em https://dash.cloudflare.com → *Workers & Pages* → *Create* → *Pages* → *Connect to Git*, escolha este repositório.
2. Build: *Framework preset* = None, *Build command* vazio, *Build output directory* = `app`.
3. Para deixar privado: no painel da Cloudflare → *Zero Trust* → *Access* → *Applications* → *Add an application* → *Self-hosted*. Em *Domain*, ponha o endereço do app (ex.: `frases-de-bolso.pages.dev`); na política, *Include → Emails* = seu e-mail. O plano gratuito cobre isso. Só quem receber o código nesse e-mail abre o app e os áudios.
4. No celular, abra o endereço `*.pages.dev`, faça o login e use *Adicionar à tela inicial*.

A cada atualização do repositório (pela automação ou por você), o Cloudflare publica a versão nova sozinho.

## Estrutura

```
app/                 o app (HTML/CSS/JS puro, instalável no celular)
  frases.json        gerado pela sincronização
  audios/            MP3 gerados (voz Alnilam, do Gemini)
scripts/
  sincronizar.mjs    Notion → Gemini → app (Node 20+, sem dependências)
.github/workflows/
  sincronizar.yml    roda todo dia e no botão "Run workflow"
```

Para trocar a voz ou o tom de um modo, edite `VOZ` e `ESTILOS` no começo de `scripts/sincronizar.mjs`.
Para rodar o app localmente: `npm run app`.
