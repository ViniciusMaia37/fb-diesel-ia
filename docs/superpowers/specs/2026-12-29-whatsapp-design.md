# WhatsApp no Perito Legislação FB: desenho

- **Data:** 29/12/2026
- **Situação:** aprovado por Vinícius em 29/12/2026. Falta a concordância do Felipe e do instrutor (seção 9). Nenhum código foi escrito.
- **Decidido por Vinícius:** público, formas de perguntar e abordagem (itens marcados com ✔).
- **Demais escolhas:** são propostas deste desenho e podem ser corrigidas na revisão.

## 1. Para que serve

✔ O consultor da FB está em visita a um cliente e surge uma dúvida de legislação do transporte. Ele pergunta ao Perito pelo WhatsApp e recebe a resposta ali, com a fonte.

### Objetivos

- Responder por WhatsApp com a **mesma base e a mesma IA do site**, sempre com a fonte.
- ✔ Aceitar **texto e áudio**.
- Guardar a conversa no histórico do consultor, para ele retomar no site.
- Custo zero no Cloudflare e no Supabase.

### Fora desta versão

- Foto, documento, vídeo e localização.
- Atendimento a clientes ou a qualquer pessoa sem conta no Perito.
- Grupos.
- Mensagens iniciadas pelo Perito (avisos, campanhas, lembretes).
- Avaliação 👍/👎 pelo WhatsApp (continua no site).

### O que faria o projeto falhar, mesmo funcionando

- O site e o WhatsApp darem respostas diferentes por usarem regras ou bases diferentes.
- O Perito afirmar uma norma sem fonte na frente do cliente.
- O Perito responder em um grupo ou a um desconhecido.

## 2. O que o consultor vê

Pergunta em texto:

```
Consultor:  <pergunta>

Perito:     <conclusão em 2 ou 3 linhas>

            Fonte: <norma e artigo>
            <link oficial>
            Conferido em <data>
            Grau de certeza: <como no site>
```

Pergunta em áudio: a resposta começa com `Entendi: "<transcrição>"`, para o consultor perceber se uma sigla ou um número saiu errado.

| Situação | O que o Perito faz |
|---|---|
| Primeiro uso | Junto com a primeira resposta, avisa que o canal é interno e pede para não enviar dados de clientes |
| Número não cadastrado | Envia **um único** aviso de canal interno. Depois, silêncio. A IA não é chamada |
| Conta desativada | Tratada como número não cadastrado |
| Ainda está com a senha provisória | Pede para entrar no site e trocar a senha primeiro |
| Grupo, ou mensagem enviada pelo próprio número | Ignora |
| Foto, documento, vídeo, figurinha | Responde que só entende texto e áudio |
| Áudio com mais de 2 minutos | Pede um áudio mais curto |
| Áudio que não deu para entender | Pede para repetir ou digitar. Não tenta adivinhar |
| A base não tem a resposta | Diz que não encontrou. Não inventa |
| Cota diária da IA esgotada, pergunta em texto | Envia os trechos encontrados na base, como o site já faz |
| Cota diária da IA esgotada, pergunta em áudio | Pede para digitar, porque a transcrição usa a mesma cota |
| Mais de 30 perguntas no dia | Avisa que o limite foi atingido e indica o site |
| Falha depois das novas tentativas | "Não consegui responder agora. Tente de novo ou use o site." |

**Continuação do assunto:** perguntas feitas até 4 horas depois da última mensagem entram na mesma conversa. Depois disso, ou se o consultor escrever `novo assunto`, começa outra.

**No site:** as conversas do canal aparecem na lista com a marca "WhatsApp".

**No painel do admin:** cada usuário ganha o campo "Celular (WhatsApp)". Deixar vazio desliga o canal para aquela pessoa.

## 3. Abordagens

| Abordagem | A favor | Contra |
|---|---|---|
| **1. Dentro do Perito, com fila** ✔ | Uma só IA e uma só base; cabe no plano gratuito do Cloudflare | O Worker passa a guardar segredos (não a chave do Supabase) |
| 2. Tudo no Supabase | Quase não mexe no Worker | Duplicaria parte da IA, com risco de respostas diferentes |
| 3. Ferramenta de automação (n8n) | Primeiro teste rápido | Mais um sistema para manter, provável custo e perguntas passando por terceiros |

**Escolhida: a 1**, porque mantém a mesma resposta nos dois canais.

## 4. Como funciona

```
WhatsApp ─► Uazapi ─► Worker: POST /api/whatsapp/webhook
                        │ confere o segredo, filtra e responde 200 na hora
                        ▼
                      Fila (Cloudflare Queues)
                        ▼
                      Worker: consumidor da fila
                        ├─ Edge Function pl-whatsapp: quem é? já respondi? histórico
                        ├─ Uazapi: baixa o áudio ─► Workers AI: transcreve
                        ├─ src/ia: busca e resposta (as mesmas do site)
                        ├─ Edge Function pl-whatsapp: grava pergunta e resposta
                        └─ Uazapi: envia a resposta
```

**Por que uma fila:** depois de responder à Uazapi, o Worker só tem mais 30 segundos para terminar o trabalho. Transcrever, buscar e responder pode passar disso. A fila também tenta de novo quando algo falha.

### Partes

| Parte | O que faz |
|---|---|
| `src/whatsapp/uazapi.js` | Único arquivo que conhece a Uazapi: lê o webhook, baixa o áudio e envia texto. Trocar de provedor é trocar este arquivo |
| `src/whatsapp/transcricao.js` | Áudio para texto (`@cf/openai/whisper-large-v3-turbo`), em português e com uma lista de siglas do setor como dica |
| `src/whatsapp/formato.js` | Monta a mensagem final. Reaproveita a regra de `public/js/resposta.js`, que já prepara texto para colar no WhatsApp |
| `src/whatsapp/index.js` | Webhook e consumidor da fila; liga as partes acima |
| `supabase/functions/pl-whatsapp` | Ações `identificar`, `buscar`, `gravar`, `nova_conversa` e `marcar_enviada`. Nada além disso |
| Migração `pl_whatsapp` | Tabelas e coluna descritas abaixo |

### Banco

- **`pl_whatsapp_contatos`**: `user_id` (único, ligado a `pl_profiles` com exclusão em cascata) e `telefone` (único, só dígitos, com 55). Leitura e escrita só por admin.
- **`pl_whatsapp_recebidas`**: `mensagem_id` (único), usuário, situação (`recebida`, `respondida`, `enviada`), a mensagem de resposta e a data. Serve para não responder duas vezes, contar o limite diário e reenviar sem chamar a IA de novo. Apagada depois de 30 dias.
- **`pl_whatsapp_avisados`**: números desconhecidos que já receberam o aviso, guardados como HMAC, com o `PL_WHATSAPP_SEGREDO` como chave (nunca o número). Apagada depois de 30 dias, quando o aviso pode ser enviado de novo.
- **`pl_conversations.canal`**: `site` (padrão) ou `whatsapp`.

RLS ligado em todas. As duas tabelas de controle não têm acesso pela API; só a Edge Function as usa. A limpeza roda dentro da própria função, sem agendador.

**Nono dígito:** o WhatsApp identifica alguns celulares brasileiros antigos sem o 9. A comparação precisa aceitar as duas formas, e o cadastro deve recusar dois usuários cujos números só difiram nisso.

### Entrega repetida

A Uazapi e a fila podem entregar a mesma mensagem mais de uma vez. A função registra o `mensagem_id` antes de tudo:

- já `enviada`: ignora;
- `respondida`, mas não enviada: só reenvia o texto guardado;
- `recebida`: processa de novo.

Resta um caso raro: se o envio der certo e a marcação falhar, o consultor recebe a resposta duas vezes. É preferível a ficar sem resposta.

A fila processa uma mensagem por vez (`max_concurrency` 1), o que também impede que duas cópias rodem juntas, e tenta até 3 vezes. Na última falha, envia o aviso de erro.

## 5. Segurança e privacidade

- **Chave secreta do Supabase:** continua só em Edge Functions, injetada pelo próprio Supabase. Não vai para o Worker.
- **Segredos novos no Worker:** `UAZAPI_TOKEN`, `WHATSAPP_WEBHOOK_SEGREDO` (prova que o aviso veio da Uazapi) e `PL_WHATSAPP_SEGREDO` (libera a Edge Function). Cadastrados com `wrangler secret put`, nunca no Git. **Isso muda o combinado de o Worker não ter segredo nenhum**, e o instrutor precisa concordar.
- **Se o `PL_WHATSAPP_SEGREDO` vazar:** quem o tiver alcança só as conversas do canal WhatsApp e a busca na base. A função não lê as conversas do site nem mexe em usuários.
- **Webhook:** segredo em cabeçalho, se a Uazapi permitir; se não, no endereço. Sem ele, responde 401 e nada entra na fila.
- **Áudio:** não é guardado. Fica só a transcrição.
- **Registros (logs):** sem telefone e sem o texto das perguntas.
- **Terceiro:** perguntas e respostas passam pela Uazapi. Por isso o aviso para não enviar dados de clientes. Pelo mesmo motivo, trechos do Método FB (conteúdo interno) ficam **fora** das respostas neste canal até o instrutor decidir o contrário.
- **Interruptor:** `WHATSAPP_ATIVO=off` desliga o canal sem afetar o site.

## 6. Risco do número

Ao que tudo indica, a Uazapi não é a API oficial do WhatsApp. Isso precisa ser confirmado com ela. Nesse tipo de serviço, o número pode ser bloqueado. Para reduzir o risco e o estrago:

- usar um número exclusivo, nunca o principal da FB;
- o Perito só responde, nunca inicia conversa;
- o site continua sendo a alternativa;
- a troca de provedor fica limitada a um arquivo.

## 7. Mudanças em partes compartilhadas

- **`src/ia` (Felipe):** hoje `buscarTrechos` exige o token do usuário logado, que não existe no WhatsApp. O módulo precisa expor a geração do embedding da pergunta; a busca em si roda na Edge Function, na mesma função SQL `pl_buscar_trechos`. `gerarResposta` precisa aceitar um pedido de resposta curta. O Método FB é retirado na Edge Function, sem mudar o `src/ia`.
- **`docs/contratos.md`:** registrar essas duas mudanças.
- **`CLAUDE.md` e `docs/arquitetura.md`:** a chave secreta passa a existir em mais Edge Functions, e o Worker passa a ter segredos.
- **`wrangler.jsonc`:** fila e variáveis novas.
- **`pl-admin-usuarios` e painel:** gravar o celular.

## 8. Ordem do trabalho

O código só começa depois do merge dos PRs #18, #19 e #20 e da ligação do `src/ia` ao site. Cada linha é um PR pequeno para a `main`.

| # | Entrega | Dono sugerido |
|---|---|---|
| 0 | Teste descartável com a Uazapi (seção 9). Não vira código do projeto | Felipe |
| 1 | Migração e campo "Celular" no painel | Vinícius |
| 2 | Edge Function `pl-whatsapp` | Vinícius |
| 3 | Busca e resposta curta no `src/ia` | Felipe |
| 4 | Webhook, fila e resposta em texto | Felipe |
| 5 | Áudio | Felipe |
| 6 | Marca "WhatsApp" no site e documentação | Vinícius |

### Como provar que funciona

- **Automático:** uma Uazapi falsa, no próprio computador. Cobre cada linha da tabela da seção 2, mensagem repetida, falha no envio, webhook sem segredo e nono dígito.
- **Segurança:** consultor A não vê a conversa do consultor B; sem o segredo, a Edge Function recusa.
- **Mesma base:** as mesmas perguntas no site e no WhatsApp citam as mesmas fontes.
- **Real:** dois consultores, em dois celulares, com texto e áudio gravado em lugar barulhento. Sempre no banco de dev.

## 9. O que confirmar antes de construir

O teste descartável (item 0) responde:

1. Formato do webhook da Uazapi. Não encontramos a documentação oficial na pesquisa.
2. Se ela aceita cabeçalho com segredo e como identifica grupo e mensagem própria.
3. Como baixar o áudio, em que formato vem e se o Whisper do Cloudflare aceita esse formato.
4. Se o consumidor da fila cabe nos 10 ms de processamento por execução do plano gratuito (esperar a rede e a IA não conta). A documentação dá a entender que esse limite também vale para filas. O ponto crítico é preparar o áudio: se não couber, a versão sai só com texto e o áudio volta para discussão. Plano pago não é alternativa.

Depende de pessoas:

1. **Igor:** token e URL da Uazapi, preço e quem paga.
2. **Igor:** qual número exclusivo será usado.
3. **Igor:** concordância com os segredos novos no Worker.
4. **Felipe:** concordância com as mudanças no `src/ia` e com a divisão da seção 8.
5. **Responsável pelo projeto Supabase definitivo:** aplicar a migração e a Edge Function nele.

## Referências

- [Limites do Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/)
- [Cloudflare Queues no plano gratuito](https://developers.cloudflare.com/changelog/post/2026-02-04-queues-free-plan/): 10 mil operações por dia
- [Preços e cota do Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/): 10 mil neurons por dia, 46,63 por minuto de áudio
