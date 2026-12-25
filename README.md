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
Em **Actions → Sincronizar frases do Notion → Run workflow**. Com crédito no Gemini (nível pago 1, 100 pedidos por dia), cada execução gera até 95 áudios: primeiro as frases marcadas como **Nova**, depois Serenidade, Motivação, Reflexão, Ironia e Zoação. Sem crédito (plano gratuito: 10 por dia, 3 por minuto), use 10 e 21000 em `MAX_POR_EXECUCAO` e `DELAY_MS` no começo de `scripts/sincronizar.mjs`.

### 4. Publicar o app (GitHub Pages)
1. Em **Settings → Pages → Build and deployment → Source**, escolha **GitHub Actions**.
2. Em **Actions → Publicar app no GitHub Pages → Run workflow**, rode a primeira vez. Depois disso, o app é publicado sozinho a cada sincronização.
3. O endereço é https://elymiranda.github.io/frases-de-bolso/. No celular, abra e use *Adicionar à tela inicial*.

Enquanto o repositório for público, frases e áudios ficam visíveis para quem tiver o link. Para fechar, deixe o repositório privado e publique pelo Cloudflare Pages com o Cloudflare Access na frente (só seu e-mail entra).

## Estrutura

```
app/                 o app (HTML/CSS/JS puro, instalável no celular)
  frases.json        gerado pela sincronização
  audios/            MP3 gerados (voz Alnilam, do Gemini)
scripts/
  sincronizar.mjs    Notion → Gemini → app (Node 20+, sem dependências)
.github/workflows/
  sincronizar.yml    roda todo dia e no botão "Run workflow"
  pages.yml          publica o app no GitHub Pages
```

Para trocar a voz ou o tom de um modo, edite `VOZ` e `ESTILOS` no começo de `scripts/sincronizar.mjs`.
Para rodar o app localmente: `npm run app`.
