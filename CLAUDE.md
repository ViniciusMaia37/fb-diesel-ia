# CLAUDE.md — Perito Legislação FB

Regras para o Claude Code de **todos** da equipe. Leia antes de qualquer alteração.

## Idioma

- Converse, escreva documentação, comentários de código, mensagens de commit e descrições de PR em **português do Brasil**.
- Nomes técnicos (funções, variáveis, bibliotecas) seguem o padrão do código.

## O projeto

Chatbot com IA (**Perito Legislação FB**, antes "Assistente Diesel") para os consultores da FB Consult tirarem dúvidas sobre a **legislação do transporte rodoviário de cargas** (ANTT, jornada do motorista, trânsito e pesos, seguros, documentos fiscais, produtos perigosos e diesel) e o Método FB, sempre citando as fontes. O repositório e os projetos técnicos mantêm o nome `fb-diesel-ia` para não quebrar links e configurações.

**Conteúdo jurídico:** todo documento novo em `knowledge/` traz `fonte`, `url` oficial e `verificado_em`. O que não foi confirmado em fonte primária fica marcado com "*Atenção: confirmar…*".

- **Hospedagem:** Cloudflare Workers (plano gratuito). As telas ficam em `public/` (HTML/CSS/JS puros) e a API em `src/worker.js`.
- **Banco e login:** Supabase (Postgres com RLS + Supabase Auth). O projeto Supabase é **compartilhado** com outros apps da FB: tudo deste app tem o prefixo `pl_`, e nunca se usa *ban* nem exclusão no Auth. O Worker usa só o token do usuário (RLS). A gestão de usuários fica na Edge Function `supabase/functions/pl-admin-usuarios`, a única com a chave secreta. Veja `docs/PLANEJAMENTO.md`.
- **IA:** Workers AI (cota diária gratuita). Sem cota, o chat responde com os trechos da base.
- **Custo zero:** nunca proponha nem ative recursos pagos (Workers Paid, Supabase Pro, add-ons).

Documentos de referência: `docs/PLANEJAMENTO.md` (etapas), `docs/arquitetura.md` e **`docs/contratos.md`** (interfaces entre módulos).

## Equipe e donos das pastas

| Pasta / arquivo | Dono | Observação |
|---|---|---|
| `src/db/`, `supabase/migrations/` (tabelas gerais) | Vinicius (@ViniciusMaia37) | Toda migração passa pela revisão dele |
| `src/auth/`, telas de login e admin em `public/` | Vinicius | |
| `src/ia/`, migrações de `document_chunks` e `buscar_trechos` | Felipe (@felipepopsin-lgtm) | |
| `src/worker.js`, `public/js/app.js`, `docs/contratos.md`, `CLAUDE.md` | Compartilhado | Só mude avisando no PR e marcando o colega |
| Aprovação, merge e deploy | Instrutor (@ibzconsult) | Ninguém além dele faz merge na `main` |

**Não altere a pasta do colega.** Se precisar de algo dela, abra uma issue ou comente no PR dele. Se o contrato em `docs/contratos.md` não atender, proponha a mudança no próprio PR, com aviso.

## Fluxo de trabalho (obrigatório)

1. Pegue uma **issue** atribuída a você. Uma issue = uma branch = um PR pequeno.
2. Crie a branch a partir da `main` atualizada: `feat/banco-...`, `feat/login-...`, `feat/ia-...`, `chore/...`, `fix/...`.
3. **Todo PR aponta para a `main`. Se o seu trabalho depende de um PR ainda aberto, espere o merge dele e só então abra o seu.**
4. Commits em português, no imperativo e curtos: "Adiciona tabela de conversas", "Corrige renovação do token".
5. **Nunca faça push na `main`, nunca faça merge e nunca use `--force` em branch dos outros.**
6. Antes de abrir o PR:
   - rode `npm test`;
   - rode `/code-review` no Claude Code e corrija o que for real;
   - confira que nenhum segredo entrou no diff.
7. Abra o PR com o template preenchido. Cite a issue (`Fecha #N`) e peça revisão do colega. O instrutor é marcado automaticamente pelo CODEOWNERS.
8. Responda aos comentários com novos commits na mesma branch. O instrutor aprova e faz o merge.

## Comandos

```bash
npm ci                           # instalar dependências
npm test                         # todos os testes (contratos + ponta a ponta local)
npm run test:unidade             # só testes rápidos, sem servidor
npm run dev:test                 # site local sem IA, em http://localhost:8787 (Supabase dev, valores em .dev.vars)
npm run kb:sync                  # envia knowledge/ para o Supabase (pede e-mail e senha de um admin do app)
```

### Scripts de instalação (npm 11.20 ou mais novo)

O `package.json` libera os scripts de instalação do `esbuild` e do `workerd` (usados pelo `wrangler`) **só nas versões exatas** listadas em `allowScripts`. Se, depois de atualizar o wrangler, o `wrangler dev` reclamar que falta o binário do workerd, rode:

```bash
npm install-scripts approve esbuild workerd
npm rebuild esbuild workerd
```

Faça commit da mudança no `package.json` junto com a atualização do wrangler.

## Regras de código

- JavaScript puro com módulos ES (`import`/`export`). Sem TypeScript, sem frameworks de frontend e sem bundler além do Wrangler.
- **Dependência nova só com justificativa no PR.** Hoje só existem `@supabase/supabase-js` (runtime) e `wrangler` (dev).
- Funções e variáveis novas em português quando forem conceitos do domínio (`conversas.listar`, `buscarTrechos`).
- Erros HTTP com `ErroHttp` de `src/comum/erros.js`.
- **Migrações:** arquivos novos em `supabase/migrations/AAAAMMDDHHMMSS_descricao.sql`. Nunca edite uma migração que já está na `main`; crie outra.
- **RLS ligado em toda tabela** do schema `public`, com políticas explícitas.
- Toda função pública de módulo tem teste. Bug corrigido ganha teste que o reproduz.

## Segredos e dados

- **Nunca** coloque chaves, senhas reais ou tokens no código, em testes, em issues ou em PRs.
- Segredos locais ficam em `.dev.vars` (fora do Git). Use `.dev.vars.example` como modelo, sem valores.
- A *service role* (chave secreta) do Supabase só existe na Edge Function `pl-admin-usuarios`, injetada pelo próprio Supabase. **Nunca** no Worker, em `.dev.vars`, nas máquinas da equipe, no navegador ou em `public/`.
- **Banco compartilhado:** toda tabela, função, índice e gatilho novo tem o prefixo `pl_`. Gatilhos em `auth.users` só agem para usuários deste app (`app_metadata.pl_app = 'perito'`).
- `knowledge/interno/` (Método FB) é conteúdo proprietário e fica fora do Git. Não cole trechos dele em issues ou PRs; o repositório é público.
- Em `test/` use só senhas e dados fictícios.

## O que não fazer

- Não mudar o visual FB (cores, fontes, layout) sem pedido.
- Não reescrever módulos inteiros num PR que deveria ser pequeno.
- Não desligar testes, o CI ou o gitleaks para "passar".
- Não criar projetos, organizações ou recursos pagos em Supabase ou Cloudflare.
