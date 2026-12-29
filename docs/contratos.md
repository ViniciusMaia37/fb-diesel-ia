# Contratos entre os módulos

Este arquivo define **o que cada módulo entrega para os outros**. Com ele, Vinicius e Felipe trabalham em paralelo sem depender do código um do outro.

- Cada módulo exporta exatamente as funções abaixo, pelo seu `index.js`.
- Até a implementação real chegar, cada `index.js` tem uma **versão provisória (stub)** que já cumpre o contrato, em memória. Os testes em `test/contratos/` validam o formato. A versão real precisa continuar passando neles.
- **Mudar um contrato** (nome, parâmetro ou campo de retorno) exige atualizar este arquivo no mesmo PR, avisar o colega na descrição e ajustar `test/contratos/`.
- Datas são strings ISO 8601 (`2026-12-01T14:30:00Z`). IDs de usuário são UUID (texto). Os demais IDs são números inteiros.

## Erros (`src/comum/erros.js`)

```js
throw new ErroHttp(404, 'Conversa não encontrada.');
```

`ErroHttp` tem `status` (número HTTP) e `message` (texto em português, pronto para mostrar ao usuário). Toda falha esperada usa `ErroHttp`. Falhas inesperadas viram 500 no `worker.js`.

## `src/auth` (Vinicius)

### Tipo `Usuario`

| Campo | Tipo | Descrição |
|---|---|---|
| `id` | string (UUID) | id do usuário no Supabase Auth |
| `email` | string | e-mail de login |
| `nome` | string | nome para exibição |
| `papel` | `'admin'` \| `'consultor'` | perfil de acesso |
| `deveTrocarSenha` | boolean | `true` enquanto estiver com senha provisória |
| `accessToken` | string | token do Supabase, usado pelo `src/db` para consultas com RLS |

### Funções

| Função | Retorno | Erros |
|---|---|---|
| `exigirUsuario(request, env, { permitirSenhaProvisoria = false } = {})` | `Promise<Usuario>` | 401 sem sessão válida · 403 com senha provisória (salvo `permitirSenhaProvisoria`) |
| `exigirAdmin(request, env)` | `Promise<Usuario>` | os de `exigirUsuario` · 403 se não for admin |

As rotas `/api/auth/*` (login, logout, `me`, troca de senha) e `/api/admin/users*` também são do Vinicius. Elas são chamadas pelo navegador, não por outros módulos.

## `src/db` (Vinicius)

```js
const repos = criarRepositorios(env, usuario);  // usuario: Usuario
await repos.conversas.listar();
```

Todas as consultas rodam **com o token do usuário** (`usuario.accessToken`), então a RLS do Supabase decide o que cada um vê. Um usuário nunca recebe dados de outro, mesmo que passe um id alheio: o resultado é `null` ou erro 404.

### Tipos

| Tipo | Campos |
|---|---|
| `Conversa` | `id`, `titulo`, `criadaEm`, `atualizadaEm` |
| `Mensagem` | `id`, `conversaId`, `papel` (`'user'` \| `'assistant'`), `conteudo`, `fontes` (`Fonte[]`), `criadaEm` |
| `Fonte` | `n`, `documentoId`, `titulo`, `secao`, `categoria`, `url`, `verificadoEm` |
| `DocumentoResumo` | `id`, `slug`, `titulo`, `categoria`, `fonte`, `url`, `verificadoEm`, `origem` (`'arquivo'` \| `'admin'`), `atualizadoEm` |
| `Documento` | `DocumentoResumo` + `conteudo` (Markdown) |

### Funções

| Função | Retorno | Observação |
|---|---|---|
| `conversas.listar()` | `Promise<Conversa[]>` | mais recentes primeiro |
| `conversas.criar({ titulo? })` | `Promise<Conversa>` | título padrão `'Nova conversa'` |
| `conversas.obter(id)` | `Promise<Conversa \| null>` | `null` se não existir ou não for do usuário |
| `conversas.renomear(id, titulo)` | `Promise<Conversa>` | 404 se não for do usuário |
| `conversas.tocar(id)` | `Promise<void>` | atualiza `atualizadaEm` |
| `conversas.excluir(id)` | `Promise<void>` | apaga as mensagens junto; 404 se não for do usuário |
| `mensagens.listar(conversaId)` | `Promise<Mensagem[]>` | ordem cronológica |
| `mensagens.inserir({ conversaId, papel, conteudo, fontes? })` | `Promise<Mensagem>` | `fontes` padrão `[]` |
| `documentos.listar()` | `Promise<DocumentoResumo[]>` | ordenados por categoria e título |
| `documentos.obter(id)` | `Promise<Documento \| null>` | |
| `documentos.salvar(doc)` | `Promise<Documento>` | sem `id` cria, com `id` atualiza. Só admin (403 para consultor) |
| `documentos.excluir(id)` | `Promise<void>` | só admin |

## `src/ia` (Felipe)

### Tipos

| Tipo | Campos |
|---|---|
| `Trecho` | `documentoId`, `documentoTitulo`, `secao`, `categoria`, `fonte`, `url`, `verificadoEm`, `texto`, `relevancia` (número, maior = mais relevante) |
| `MensagemHistorico` | `papel` (`'user'` \| `'assistant'`), `conteudo` |
| `RespostaWeb` | `links` (`LinkWeb[]`), `sugestoesPesquisa` (HTML do Google ou `null`) |
| `LinkWeb` | `titulo`, `url` (sem alterar), `dominio`, `oficial` (boolean: `.gov.br`, `.leg.br`, `.jus.br`, `.mp.br`) |

### Funções

| Função | Retorno | Observação |
|---|---|---|
| `indexarDocumento(env, documento, { token } = {})` | `Promise<{ trechos: number }>` | divide o `Documento` em trechos, gera embeddings e grava, substituindo os trechos anteriores do mesmo documento. Chamado ao salvar um documento. 400 se faltar `id` ou `conteudo` |
| `removerDocumento(env, documentoId, { token } = {})` | `Promise<void>` | apaga todos os trechos do documento, que deixa de aparecer em `buscarTrechos`. Chamado logo depois de `documentos.excluir`. Não falha se o documento já não tiver trechos |
| `reindexarTudo(env, documentos, aoProgredir?, { token } = {})` | `Promise<{ documentos: number, trechos: number, falhas: Array<{ id, titulo, erro }> }>` | comando "reindexar tudo": chama `indexarDocumento` para cada `Documento` completo, um por vez. Um documento com erro não interrompe os outros; ele vai para `falhas` |
| `buscarTrechos(env, pergunta, { limite = 6, token } = {})` | `Promise<Trecho[]>` | ordenados por `relevancia` decrescente; no máximo `limite` |

`token` é o token de acesso do usuário logado, o mesmo que o Worker usa nas consultas com RLS. O Worker não tem a chave secreta do Supabase: a busca roda com o token do usuário, e indexar ou remover trechos passa pela Edge Function `pl-ia-trechos`, que exige um admin ativo. Com o banco configurado, chamar sem `token` dá 401; sem banco (testes e ambiente local), o `token` é ignorado.
| `gerarResposta(env, historico, trechos, aoReceberTexto)` | `Promise<{ texto: string, origem: 'ia' \| 'trechos', web?: RespostaWeb }>` | chama `aoReceberTexto(pedaco)` a cada pedaço. `origem: 'trechos'` quando a IA está desligada ou falha antes de responder (plano B). `web` só vem quando a busca na web foi usada |

Na versão real (etapa 4a), a tabela `pl_document_chunks` também deve ter chave estrangeira para `pl_documents` com `ON DELETE CASCADE`, e `pl_buscar_trechos` deve ignorar documentos excluídos. Assim, um documento apagado nunca reaparece nas respostas, mesmo que `removerDocumento` não seja chamado. Todo objeto do banco tem o prefixo `pl_`, porque o projeto Supabase é compartilhado com outros apps da FB.

**Busca na web (Gemini):** quando `web` vier, a tela deve mostrar os `links` sem alterar e o HTML de `sugestoesPesquisa` junto da resposta. Isso é exigência dos termos da busca do Google na Gemini. A busca fica desligada (`IA_BUSCA_WEB` diferente de `"on"`) até a etapa 5 ligar essa exibição. No modelo padrão (`gemini-3.5-flash-lite`), a busca pela API exige faturamento, conforme a [tabela de preços do Google](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite).

`historico` é `MensagemHistorico[]` e termina com a pergunta atual. As citações `[1]`, `[2]` na resposta referem-se à posição do trecho em `trechos` (começando em 1).
