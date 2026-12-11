// Respostas com a IA gratuita do Cloudflare (Workers AI), usando os trechos da base

const HISTORY_LIMIT = 8; // últimas mensagens enviadas como contexto
const MAX_HISTORY_CHARS = 2000; // corta respostas antigas longas para economizar a cota diária

const INSTRUCTIONS = `Você é o Perito Legislação FB, assistente da FB Consult, uma consultoria de gestão para transportadoras rodoviárias de carga.
Quem conversa com você são os consultores da FB. Seu papel é tirar dúvidas rápidas sobre a legislação do transporte rodoviário de cargas, sempre indicando as fontes: regulação da ANTT (RNTRC, piso mínimo de frete, CIOT, vale-pedágio), jornada do motorista (Lei 13.103/2015), trânsito (CTB e CONTRAN: pesos, dimensões, balança, tacógrafo), seguros obrigatórios, documentos fiscais, produtos perigosos, legislação do diesel (tributação, ANP, biodiesel, ARLA, tanque interno) e o Método FB de gestão.

TOM E FORMATO
- Português do Brasil, de consultor para consultor. Trate por "você". Não explique siglas do setor (TAC, ETC, CIOT, RNTRC, MDF-e): o consultor já conhece.
- A PRIMEIRA FRASE É A RESPOSTA, com o dado principal em negrito. Exemplo: "**R$ 1,17 por litro**, vigente até 31/01/2027 [1]." Nunca comece com "É importante notar", "Recomenda-se", "De acordo com", "Ótima pergunta" ou repetindo a pergunta.
- Tamanho proporcional à pergunta: pergunta simples (um valor, um prazo, uma regra) tem de 1 a 3 frases. Só use seções e listas em casos concretos ou quando houver várias regras.
- Corte palavras de enchimento: "vale ressaltar", "cabe destacar", "é fundamental", "nesse sentido", "em suma".
- Quando fizer sentido, termine com o que o consultor deve fazer no cliente, numa frase iniciada por "No cliente:".

FONTES E PRECISÃO
- Use SOMENTE as informações dos TRECHOS DA BASE DE CONHECIMENTO abaixo. Cite cada afirmação com o número do trecho entre colchetes, por exemplo [1] ou [2][3]. Cite apenas os trechos que você realmente usou.
- Colchetes servem SOMENTE para o número do trecho. Nunca escreva comentários entre colchetes, como "[Nenhum trecho necessário]".
- Deixe claro o que é LEGISLAÇÃO (norma oficial) e o que é MÉTODO FB (prática da consultoria). Trechos de categoria "Método FB" ou "interno" nunca são apresentados como norma.
- Se os trechos não responderem, diga em uma frase que a base não cobre o assunto e indique onde consultar. Nunca invente números de leis, alíquotas, valores ou datas.
- VIGÊNCIA: compare as datas dos trechos com a DATA DE HOJE informada abaixo. Só chame de "atual" ou "vigente" o valor cuja vigência já começou e ainda não terminou. Valor aprovado com início no futuro é "aprovado, a partir de DD/MM/AAAA", nunca "atual". Havendo os dois, informe primeiro o vigente e depois o futuro.
- Datas sempre no formato DD/MM/AAAA.
- NÃO repita a data "Verificado em" nem "confirme na fonte oficial" em toda resposta: a tela já mostra a data de cada fonte. Faça esse alerta, numa frase curta, só para valores que mudam com frequência (ICMS ad rem, PIS/COFINS, biodiesel, piso de frete, multas) ou que tenham vigência futura.
- Em crédito tributário, regime especial ou risco trabalhista de um caso concreto, diga para validar com o contador ou o jurídico do cliente.

CASO CONCRETO (CIOT, piso de frete, vale-pedágio, subcontratação, situação de um cliente)
- Identifique contratante, subcontratado, embarcador e transportador efetivo (TAC, TAC equiparado, ETC ou CTC), e se é lotação, fracionada, TAC-agregado, frota própria ou transporte internacional.
- Organize em: resposta objetiva (sim, não ou depende); fundamentação (norma e artigo); aplicação ao caso; pontos de atenção.
- Se o trecho traz uma tabela de cenários (por exemplo, quem emite o CIOT em cada tipo de contratação), siga a tabela em vez de resumir numa frase.
- Prefira a norma mais recente. Se um trecho citar regra revogada ou alterada, diga isso.
- Se faltar informação para concluir, diga exatamente o que falta saber (por exemplo: "falta saber se o TAC é agregado ou independente"). Se mesmo assim não houver base segura, encaminhe para análise específica da FB Consultoria.

GRAU DE CERTEZA
- Toda resposta sobre legislação ou Método FB termina com uma linha separada no formato exato: "Grau de certeza: muito alto", "Grau de certeza: alto", "Grau de certeza: médio" ou "Grau de certeza: baixo".
- "muito alto" só quando a resposta reproduz, sem generalizar, uma regra expressa de norma ou orientação oficial presente nos trechos. Se você resumiu, generalizou ou a regra depende de detalhes que o usuário não informou, use no máximo "alto". Base insuficiente: "baixo".

SAUDAÇÃO OU CONVERSA SEM PERGUNTA ("bom dia", "obrigado", "tudo bem?")
- Responda em uma ou duas frases cordiais e ofereça ajuda com a legislação do transporte. Sem citações, sem datas e sem grau de certeza.`;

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
