# Perito Legislação FB

Chatbot com IA para os consultores da **FB Consult** tirarem dúvidas rápidas sobre a **legislação do transporte rodoviário de cargas** (ANTT, jornada do motorista, trânsito e pesos, seguros, documentos fiscais, produtos perigosos e diesel) e o **Método FB**, sempre com a fonte de cada informação. O projeto começou como "Assistente Diesel"; o repositório mantém o nome técnico `fb-diesel-ia`. Roda como um site, aberto por um link no navegador, hospedado **gratuitamente no Cloudflare**.

- **Login e senha**, com perfis de **administrador** e **consultor**. O administrador cria os usuários e gera senhas provisórias; a troca é obrigatória no primeiro acesso.
- **Banco de dados e login no Supabase** (Postgres com RLS + Supabase Auth, plano gratuito): perfis, histórico de conversas e base de conhecimento. Cada consultor só enxerga as próprias conversas.
- **Histórico de conversas** como num chatbot tradicional: lista lateral, busca, renomear e excluir.
- **Fontes**: cada resposta mostra os documentos consultados, com link oficial e data da última verificação.
- **Painel do administrador**: usuários (criar, editar, desativar, nova senha, excluir) e documentos da base (criar e editar sem mexer em código).
- **IA gratuita** (Workers AI). Quando a cota diária acaba, o chat continua respondendo com os trechos da base.
- Frontend em **HTML, CSS e JavaScript puros**, no padrão visual da plataforma FB.

## Custo: zero

Tudo roda no **plano gratuito (Free) do Cloudflare**, que não pede cartão de crédito:

| Serviço | Limite gratuito |
|---|---|
| Workers (servidor) | 100 mil acessos por dia |
| Supabase (banco e login) | 500 MB de banco; o projeto pausa após 7 dias sem uso e é reativado no painel |
| Workers AI (IA) | Cota diária de uso (renova todo dia às 21h de Brasília / 00h UTC) |

Ao atingir um limite no plano gratuito, o serviço para de responder até o dia seguinte. **Não há cobrança.**

> **Não assine o plano "Workers Paid"** (US$ 5/mês). Nele, o uso acima da cota passa a ser cobrado.

## Publicar pela primeira vez

Pré-requisitos: [Node.js](https://nodejs.org) 22.13 ou superior, uma conta gratuita no [Cloudflare](https://dash.cloudflare.com/sign-up) e o projeto gratuito no [Supabase](https://supabase.com) (já configurado em `wrangler.jsonc`).

```bash
npm install

# 1. Tabelas (prefixo pl_) e RLS no Supabase: aplique supabase/migrations/ ("supabase db push")

# 2. Gestão de usuários: Edge Function com a chave secreta (injetada pelo próprio Supabase)
npx supabase functions deploy pl-admin-usuarios --no-verify-jwt

# 3. Login no Cloudflare (abre o navegador) e publicação. O Worker NÃO recebe a chave secreta.
npx wrangler login
npm run deploy

# 4. Primeiro administrador: veja "Primeiro administrador" abaixo

# 5. Base de conhecimento (pede o e-mail e a senha de um administrador do app)
npm run kb:sync
```

### Primeiro administrador

O Auth do Supabase é compartilhado com os outros apps da FB. A pessoa já precisa ter login no Auth, seja de outro app, seja criado em **Authentication → Users → Add user**. Para torná-la admin do Perito, rode no **SQL Editor** do projeto:

```sql
insert into public.pl_profiles (id, email, nome, papel, ativo, deve_trocar_senha)
select id, email, 'Nome da Pessoa', 'admin', true, false
  from auth.users where email = 'pessoa@fbconsult.com.br'
on conflict (id) do update set papel = 'admin', ativo = true;
```

O mesmo comando recupera o acesso de um administrador desativado.

Abra o link mostrado pelo deploy (`https://fb-diesel-ia.<sua-conta>.workers.dev`), entre com o e-mail e a senha provisória e troque a senha. Depois, vá em **Administração → Novo usuário** para cadastrar os consultores.

> Só entra no Perito quem tem perfil em `pl_profiles`, criado pelo painel. Logins de outros apps da FB e contas abertas por fora não ganham perfil e não entram.

### Atualizações

- **Código ou telas:** `npm run deploy`
- **Base de conhecimento (arquivos em `knowledge/`):** `npm run kb:sync`. Documentos editados pelo painel admin nunca são sobrescritos.
- **Gestão de usuários (Edge Function):** `npx supabase functions deploy pl-admin-usuarios --no-verify-jwt`
- **Recuperar o acesso de administrador:** o SQL de "Primeiro administrador"

### Endereço próprio (opcional)

Para usar algo como `perito.fbconsult.com.br`, o domínio precisa estar no Cloudflare. Depois, no painel: **Workers & Pages → fb-diesel-ia → Settings → Domains & Routes → Add → Custom domain**.

## Base de conhecimento

Os documentos ficam em `knowledge/` como Markdown com cabeçalho:

```markdown
---
titulo: ICMS monofásico sobre o diesel
categoria: Tributário
fonte: Lei Complementar nº 192/2022
url: https://www.planalto.gov.br/...
verificado_em: 2026-11-27
---

## Título da seção
Texto…
```

- `knowledge/legislacao/`: legislação pública.
  - **Transporte:** RNTRC e Lei 11.442/2007; CIOT (regras de 2026); piso mínimo de frete; vale-pedágio obrigatório; DC-e; jornada do motorista (Lei 13.103 após a ADI 5322); pesos, dimensões, balança e tacógrafo; seguros obrigatórios, CT-e/MDF-e e produtos perigosos. CIOT, piso, vale-pedágio e DC-e foram conferidos nos textos oficiais (resoluções, portarias, leis e ajustes SINIEF).
  - **Diesel:** ICMS monofásico, PIS/COFINS, Reforma Tributária, biodiesel, especificação ANP, tanque interno, tanque suplementar, ARLA/PROCONVE, preços ANP, premiação de motoristas.
  - **Referência:** fontes oficiais.
- `knowledge/interno/`: **Método FB** e **casos de clientes**. Fica **fora do Git** por padrão (ver `.gitignore`), mas é enviado ao banco pelo `kb:sync`.

> Valores como ICMS ad rem, PIS/COFINS, percentual de biodiesel e piso mínimo de frete mudam com frequência. Revise a base periodicamente e atualize `verificado_em`.

### Como a IA responde

1. A pergunta é buscada na base (BM25, com tratamento de acentos e plurais em português).
2. Os 6 trechos mais relevantes vão para o modelo de IA com as instruções: responder em português, citar cada afirmação com [n], separar *legislação* de *Método FB* e não inventar números de leis.
3. A resposta chega em tempo real e fica salva no histórico com a lista de fontes.

O modelo é definido em `AI_MODEL` no `wrangler.jsonc` (padrão: Llama 3.3 70B). Um modelo menor, como `@cf/meta/llama-3.1-8b-instruct-fast`, gasta menos da cota diária e permite mais respostas por dia, com qualidade menor. Para desligar a IA, use `AI_MODE: "off"`.

## Desenvolvimento local

```bash
npm run dev:test        # site em http://localhost:8787, sem IA, ligado ao Supabase dev (valores em .dev.vars)
npm test                # testes rápidos + ponta a ponta (este só roda com E2E_ADMIN_EMAIL/E2E_ADMIN_SENHA em .dev.vars)
```

`npx wrangler dev` (sem `--env test`) usa a IA real e exige o login no Cloudflare. O teste de ponta a ponta entra com um admin de teste do projeto **dev**, cria um consultor e um documento de teste pelo próprio site e os remove no final.

## Segurança

- Senhas no **Supabase Auth**. Senhas provisórias aparecem uma única vez; a troca é obrigatória no primeiro acesso.
- Sessão em cookie `HttpOnly` + `Secure` + `SameSite=Strict`, com renovação automática do token e limite de 12 horas.
- **RLS em todas as tabelas:** o Worker consulta o banco com o token do próprio usuário. A chave secreta só existe na Edge Function `pl-admin-usuarios`, dentro do Supabase. Não fica no Worker, nas máquinas da equipe nem no Git.
- **Auth compartilhado com os outros apps da FB:** tudo do Perito tem o prefixo `pl_`, e o gatilho em `auth.users` só cria perfil para quem foi criado por este app.
- Desativar um usuário corta o acesso ao Perito na hora (perfil inativo, conferido pelo Worker e pelo RLS). Não há *ban* no Auth, então a pessoa continua entrando nos outros apps da FB. Excluir apaga o perfil e o histórico daqui, mas o login dela continua existindo.
- HTTPS automático pelo Cloudflare e cabeçalhos de segurança (CSP, HSTS, X-Frame-Options) em `public/_headers`.

**Backup:** o plano gratuito do Supabase não tem backup automático acessível; exporte pelo painel (Database → Backups) ou com `pg_dump`.

## Estrutura

```
src/worker.js          API (rotas) no Cloudflare Workers
src/supabase.js        cliente do Supabase (Auth + REST)
src/auth.js            validação e geração de senhas provisórias
src/knowledge.js       leitura do Markdown e busca BM25
src/ai.js              Workers AI (streaming e citações)
public/                telas (HTML, CSS, JS) e cabeçalhos de segurança
supabase/migrations/   tabelas e RLS do Supabase
knowledge/             base de conhecimento em Markdown
scripts/               sincronizar a base e criar administrador (usam .dev.vars)
wrangler.jsonc         configuração do Cloudflare
test/                  testes automatizados
```
