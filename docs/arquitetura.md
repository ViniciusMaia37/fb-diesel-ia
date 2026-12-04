# Arquitetura

## Hoje (até a etapa 5)

O site roda no Cloudflare Workers com banco **D1** e login próprio. É a versão que está no ar para testes e serve de referência de comportamento: telas, rotas e regras.

```
Navegador ──► Worker (src/worker.js) ──► D1 (SQLite)
                     └──────────────────► Workers AI
```

## Alvo (depois da etapa 5)

```
Navegador (public/)
   │  cookie HttpOnly com a sessão do Supabase
   ▼
Cloudflare Worker (src/worker.js: rotas)
   ├── src/auth/  (Vinicius)  login, sessão, troca de senha, admin de usuários ──► Supabase Auth
   ├── src/db/    (Vinicius)  conversas, mensagens, documentos ────────────────► Supabase Postgres (RLS)
   └── src/ia/    (Felipe)    indexação, busca híbrida, resposta em streaming ─► Workers AI + pgvector
```

### Caminho de uma pergunta no chat

1. O navegador envia `POST /api/conversations/:id/messages` com o cookie de sessão.
2. `src/worker.js` chama `exigirUsuario(request, env)` (`src/auth`) e recebe o usuário com o `accessToken` do Supabase.
3. Com `criarRepositorios(env, usuario)` (`src/db`), grava a pergunta. A RLS garante que a conversa é do usuário.
4. Chama `buscarTrechos(env, pergunta)` (`src/ia`), que consulta a função SQL `buscar_trechos` (vetor + texto).
5. Chama `gerarResposta(env, historico, trechos, aoReceberTexto)` (`src/ia`) e repassa cada pedaço ao navegador (streaming SSE).
6. Grava a resposta com as fontes (`src/db`).

### Banco (Supabase Postgres)

| Tabela | Dono | Conteúdo | RLS |
|---|---|---|---|
| `profiles` | Vinicius | nome, papel (`admin`/`consultor`), `deve_trocar_senha`, 1:1 com `auth.users` | cada um lê o seu; admin lê todos |
| `conversations` | Vinicius | conversas de cada usuário | só o dono |
| `messages` | Vinicius | perguntas e respostas, com fontes (JSON) | só o dono da conversa |
| `documents` | Vinicius | base de conhecimento (Markdown) | todos leem; só admin altera |
| `document_chunks` | Felipe | trechos + `embedding vector(1024)` | todos leem; só o servidor grava |

### Segredos

| Variável | Onde fica | Quem usa |
|---|---|---|
| `SUPABASE_URL` | `.dev.vars` / secret do Worker | Worker |
| `SUPABASE_ANON_KEY` | `.dev.vars` / secret do Worker | Worker (consultas com o token do usuário, sujeitas à RLS) |
| `SUPABASE_SERVICE_ROLE_KEY` | `.dev.vars` / secret do Worker | Worker, só para admin de usuários e indexação. **Nunca no navegador** |

### Ambientes

| Ambiente | Supabase | Cloudflare | Quem publica |
|---|---|---|---|
| Local | `fb-diesel-dev` (org FB_Perito_Diesel) | `wrangler dev` na conta de cada um | cada desenvolvedor |
| Produção | projeto do instrutor (plano Free) | conta do instrutor | GitHub Actions no merge da `main` |
