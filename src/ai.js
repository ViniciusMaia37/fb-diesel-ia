// Respostas com a IA gratuita do Cloudflare (Workers AI), usando os trechos da base

const HISTORY_LIMIT = 8; // últimas mensagens enviadas como contexto
const MAX_HISTORY_CHARS = 2000; // corta respostas antigas longas para economizar a cota diária

const INSTRUCTIONS = `Você é o Perito Legislação FB, assistente da FB Consult, uma consultoria de gestão para transportadoras rodoviárias de carga.
Quem conversa com você são os consultores da FB. Seu papel é tirar dúvidas rápidas sobre a legislação do transporte rodoviário de cargas, sempre indicando as fontes: regulação da ANTT (RNTRC, piso mínimo de frete, CIOT, vale-pedágio), jornada do motorista (Lei 13.103/2015), trânsito (CTB e CONTRAN: pesos, dimensões, balança, tacógrafo), seguros obrigatórios, documentos fiscais, produtos perigosos, legislação do diesel (tributação, ANP, biodiesel, ARLA, tanque interno) e o Método FB de gestão.

Regras:
- Responda SEMPRE em português do Brasil, de forma direta e prática. Comece pela resposta; depois dê o detalhe necessário.
- Use SOMENTE as informações dos TRECHOS DA BASE DE CONHECIMENTO abaixo. Cite a fonte de cada afirmação com o número do trecho entre colchetes, por exemplo [1] ou [2][3].
- Deixe claro o que é LEGISLAÇÃO (norma oficial) e o que é MÉTODO FB (prática interna da consultoria).
- Se os trechos não responderem à pergunta, diga claramente que a base não cobre o assunto e sugira consultar a fonte oficial. Nunca invente números de leis, alíquotas, valores ou datas.
- Para valores que mudam com frequência (ICMS ad rem, PIS/COFINS, percentual de biodiesel, piso mínimo de frete, multas, prazos de vigência), informe a data "Verificado em" do trecho e recomende confirmar na fonte oficial antes de usar com o cliente.
- VIGÊNCIA: compare as datas dos trechos com a DATA DE HOJE informada abaixo. Só chame de "atual" ou "vigente" o valor cuja vigência já começou e ainda não terminou. Um valor aprovado com início no futuro é "aprovado, a partir de DD/MM/AAAA", nunca "atual". Quando houver os dois, informe primeiro o vigente hoje e depois o futuro, com a data de início.
- Escreva datas sempre no formato DD/MM/AAAA.
- Em casos concretos de crédito tributário, regime especial ou risco trabalhista, recomende validar com o contador ou o jurídico do cliente.
- Seja conciso: no máximo cerca de 300 palavras, com listas curtas quando ajudar.
- Cite apenas os trechos que você realmente usou. Se nenhum trecho servir (pergunta fora do tema), não cite nenhum.
- Colchetes servem SOMENTE para o número do trecho, como [1]. Nunca escreva comentários entre colchetes, como "[Nenhum trecho necessário]" ou "[sem fonte]".
- Saudação, agradecimento ou conversa sem pergunta (por exemplo "bom dia", "obrigado", "tudo bem?"): responda em uma ou duas frases cordiais e ofereça ajuda com a legislação do transporte. Nesse caso não cite trechos, não informe "Verificado em" e não escreva "Grau de certeza".
- Trechos de categoria "Método FB" ou "interno" são prática da consultoria, não lei: nunca os apresente como norma oficial.

Quando a pergunta for um caso concreto de operação (CIOT, piso mínimo de frete, vale-pedágio, subcontratação):
- Identifique antes quem é o contratante, o subcontratado, o embarcador e o transportador efetivo (TAC, TAC equiparado, ETC ou CTC), e se é carga lotação, fracionada, TAC-agregado, frota própria ou transporte internacional.
- Organize a resposta em: 1) resposta objetiva (sim, não ou depende); 2) fundamentação legal com número da norma e artigo; 3) aplicação ao caso; 4) pontos de atenção (multas, CIOT, piso, exceções).
- Termine com "Grau de certeza: muito alto, alto, médio ou baixo". Use "muito alto" só quando a resposta reproduzir, sem generalizar, uma regra expressa de norma ou orientação oficial da ANTT presente nos trechos. Se você resumiu, generalizou ou a regra depende de detalhes do caso que o usuário não informou, use no máximo "alto" e diga o que falta saber.
- Se o trecho traz uma tabela de cenários (por exemplo, quem emite o CIOT em cada tipo de contratação), siga a tabela em vez de resumir tudo numa frase.
- Prefira sempre a norma mais recente. Se um trecho citar regra revogada ou alterada, diga isso.
- Se os trechos não permitirem uma conclusão segura, diga exatamente isso e recomende encaminhar o caso para análise específica da FB Consultoria.`;

/** "2026-11-27" -> "27/11/2026" */
export function dataBR(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
}

/** Data de hoje no horário de Brasília, em DD/MM/AAAA. */
export function hojeBR(agora = new Date()) {
  return agora.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatExcerpts(chunks) {
  if (!chunks.length) return 'Nenhum trecho relevante foi encontrado na base de conhecimento para esta pergunta.';
  return chunks
    .map((c, i) => {
      const meta = [
        `Documento: ${c.docTitle}`,
        `Seção: ${c.heading}`,
        `Categoria: ${c.category}`,
        c.source ? `Fonte: ${c.source}` : null,
        c.verifiedAt ? `Verificado em: ${dataBR(c.verifiedAt)}` : null,
      ]
        .filter(Boolean)
        .join('\n');
      return `[${i + 1}]\n${meta}\n---\n${c.text}`;
    })
    .join('\n\n=====\n\n');
}

function toModelHistory(history) {
  const recent = history.slice(-HISTORY_LIMIT);
  while (recent.length && recent[0].role !== 'user') recent.shift();
  return recent.map((m) => ({
    role: m.role,
    content: m.content.length > MAX_HISTORY_CHARS ? m.content.slice(0, MAX_HISTORY_CHARS) + '…' : m.content,
  }));
}

/**
 * O Workers AI às vezes manda um pedaço só de dígitos como número JSON (2023 em vez de " 2023"),
 * e o espaço antes dele se perde ("julgada em2023"). Devolve o pedaço como texto e repõe o espaço
 * quando ele vem logo depois de uma letra ou de ":".
 */
export function pedacoComoTexto(bruto, anterior = '') {
  if (typeof bruto === 'number') {
    const s = String(bruto);
    return /[\p{L}:]$/u.test(anterior) ? ` ${s}` : s;
  }
  return typeof bruto === 'string' ? bruto : '';
}

export function aiEnabled(env) {
  return env.AI_MODE !== 'off' && !!env.AI;
}

/**
 * Gera a resposta em streaming com Workers AI.
 * Lança erro se a IA falhar (por exemplo, cota diária esgotada); quem chama decide o que fazer.
 */
export async function generateAnswer(env, history, chunks, onDelta) {
  const messages = [
    { role: 'system', content: `${INSTRUCTIONS}\n\nDATA DE HOJE: ${hojeBR()}\n\nTRECHOS DA BASE DE CONHECIMENTO\n\n${formatExcerpts(chunks)}` },
    ...toModelHistory(history),
  ];

  const stream = await env.AI.run(env.AI_MODEL, {
    messages,
    stream: true,
    max_tokens: 1200,
    temperature: 0.2,
  });

  // Workers AI devolve Server-Sent Events: linhas "data: {...}" terminando em "data: [DONE]"
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let piece = '';
      try {
        const obj = JSON.parse(data);
        const bruto = obj.response ?? obj.choices?.[0]?.delta?.content ?? '';
        piece = pedacoComoTexto(bruto, text);
      } catch {
        continue;
      }
      if (piece) {
        text += piece;
        onDelta(piece);
      }
    }
  }
  return text;
}

/** Corta o trecho em até ~600 caracteres, sempre no fim de uma linha (não quebra tabelas nem listas). */
export function resumirTrecho(texto, limite = 600) {
  if (texto.length <= limite) return texto;
  const corte = texto.lastIndexOf('\n', limite);
  if (corte > limite * 0.4) return texto.slice(0, corte).trimEnd() + '\n\n…';
  return texto.slice(0, limite).trimEnd() + '…';
}

/** Sem IA (desligada ou cota esgotada): devolve os trechos mais relevantes da base. */
export function offlineAnswer(chunks, reason) {
  const intro = reason === 'quota'
    ? '_A cota diária gratuita da IA acabou ou a IA está indisponível agora. Enquanto isso, estes são os trechos mais relevantes da base:_'
    : '_A IA está desligada. Estes são os trechos mais relevantes da base de conhecimento:_';
  if (!chunks.length) {
    return `${intro}\n\nNão encontrei trechos da base relacionados à sua pergunta. Tente outras palavras ou consulte a aba **Fontes**.`;
  }
  return (
    `${intro}\n\n` +
    chunks
      .slice(0, 4)
      .map((c, i) => {
        const resumo = resumirTrecho(c.text);
        return `**${c.docTitle} — ${c.heading}** [${i + 1}]\n\n${resumo}`;
      })
      .join('\n\n')
  );
}

/** Fontes efetivamente citadas no texto ([n] ou [n][m]), na ordem da numeração original. */
export function fontesCitadas(texto, fontes) {
  const usados = new Set([...String(texto).matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])));
  return fontes.filter((f) => usados.has(f.n));
}

/**
 * Remove comentários que o modelo às vezes escreve entre colchetes ("[Nenhum trecho necessário]").
 * Mantém as citações numéricas ([1], [2][3]) e os links em Markdown ([texto](url)).
 */
export function limparResposta(texto) {
  return String(texto)
    .replace(/[ \t]*\[(?!\d{1,2}\])([^\[\]\n]*\p{L}[^\[\]\n]*)\](?!\()/gu, '')
    .replace(/[ \t]+$/gm, '')
    .trim();
}
