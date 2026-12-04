// Resposta da IA em streaming (dono: Felipe) — etapa 4c
//
// Provedores (variável IA_PROVEDOR):
//   - "workers-ai" (padrão): IA gratuita do Cloudflare (binding env.AI, modelo env.AI_MODEL).
//   - "gemini": Google Gemini pela API REST (segredo GEMINI_API_KEY). Plano gratuito do Google.
//     Com IA_BUSCA_WEB = "on", a Gemini pesquisa no Google, priorizando fontes oficiais.
// Sem IA (AI_MODE = "off", sem chave ou cota esgotada) responde com os trechos da base (plano B).
import { offlineAnswer } from '../ai.js';
import { montarInstrucoes, recortarHistorico } from './prompt.js';

const MODELO_WORKERS_AI = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MODELO_GEMINI = 'gemini-2.5-flash'; // gratuito, com busca no Google grátis até 500 pedidos/dia
const URL_GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_TOKENS = 1200;

// Domínios considerados fonte OFICIAL (governo, legislativo, judiciário, ministério público)
const SUFIXOS_OFICIAIS = ['.gov.br', '.leg.br', '.jus.br', '.mp.br', '.def.br'];

export function ehFonteOficial(dominio) {
  const d = String(dominio || '').toLowerCase().replace(/^www\./, '');
  return d === 'gov.br' || SUFIXOS_OFICIAIS.some((s) => d.endsWith(s));
}

/** Qual IA usar com esta configuração: 'gemini', 'workers-ai' ou null (plano B). */
export function provedorAtivo(env) {
  if (env.AI_MODE === 'off') return null;
  if (env.IA_PROVEDOR === 'gemini') return env.GEMINI_API_KEY ? 'gemini' : null;
  return env.AI ? 'workers-ai' : null;
}

/** Plano B: os trechos mais relevantes da base, sem IA. */
function planoB(trechos, motivo, aoReceberTexto) {
  const chunks = trechos.map((t) => ({ docTitle: t.documentoTitulo, heading: t.secao, text: t.texto }));
  const texto = offlineAnswer(chunks, motivo);
  aoReceberTexto(texto);
  return { texto, origem: 'trechos' };
}

/**
 * Gera a resposta (contrato de src/ia em docs/contratos.md).
 * @returns {Promise<{ texto: string, origem: 'ia'|'trechos', web?: { links: Array, sugestoesPesquisa: string|null } }>}
 */
export async function gerarResposta(env, historico, trechos, aoReceberTexto = () => {}) {
  const provedor = provedorAtivo(env);
  if (!provedor) return planoB(trechos, 'off', aoReceberTexto);

  let texto = '';
  const emitir = (pedaco) => {
    if (!pedaco) return;
    texto += pedaco;
    aoReceberTexto(pedaco);
  };

  try {
    const extra = provedor === 'gemini'
      ? await respostaGemini(env, historico, trechos, emitir)
      : await respostaWorkersAI(env, historico, trechos, emitir);
    if (!texto) return planoB(trechos, 'quota', aoReceberTexto);
    return { texto, origem: 'ia', ...extra };
  } catch (err) {
    console.error('[IA] erro ao gerar resposta:', err?.status || '', err?.message || err);
    // Nada foi enviado ainda: cai para o plano B (cota esgotada, IA fora do ar, chave inválida)
    if (!texto) return planoB(trechos, 'quota', aoReceberTexto);
    // Já saiu parte da resposta: avisa que foi interrompida, sem misturar com o plano B
    emitir('\n\n_(A resposta foi interrompida. Tente novamente em instantes.)_');
    return { texto, origem: 'ia' };
  }
}

// ---------- Workers AI (Cloudflare) ----------

async function respostaWorkersAI(env, historico, trechos, emitir) {
  const mensagens = [
    { role: 'system', content: montarInstrucoes(trechos, { buscaWeb: false }) },
    ...recortarHistorico(historico).map((m) => ({ role: m.papel, content: m.conteudo })),
  ];
  const stream = await env.AI.run(env.AI_MODEL || MODELO_WORKERS_AI, {
    messages: mensagens,
    stream: true,
    max_tokens: MAX_TOKENS,
    temperature: 0.2,
  });
  // Server-Sent Events: linhas "data: {...}" terminando em "data: [DONE]"
  await lerSSE(stream, (dado) => {
    if (dado === '[DONE]') return;
    const obj = JSON.parse(dado);
    emitir(obj.response ?? obj.choices?.[0]?.delta?.content ?? '');
  });
  return {};
}

// ---------- Gemini (Google) ----------

async function respostaGemini(env, historico, trechos, emitir) {
  const buscaWeb = env.IA_BUSCA_WEB === 'on';
  const corpo = {
    systemInstruction: { parts: [{ text: montarInstrucoes(trechos, { buscaWeb }) }] },
    contents: recortarHistorico(historico).map((m) => ({
      role: m.papel === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.conteudo }],
    })),
    generationConfig: { maxOutputTokens: MAX_TOKENS, temperature: 0.2 },
  };
  if (buscaWeb) corpo.tools = [{ googleSearch: {} }];

  const modelo = env.GEMINI_MODEL || MODELO_GEMINI;
  const resp = await fetch(`${env.GEMINI_BASE_URL || URL_GEMINI}/models/${modelo}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify(corpo),
  });
  if (!resp.ok || !resp.body) {
    const err = new Error(`Gemini respondeu ${resp.status}`);
    err.status = resp.status;
    throw err;
  }

  let fundamentacao = null;
  let motivoFim = null;
  await lerSSE(resp.body, (dado) => {
    const obj = JSON.parse(dado);
    const cand = obj.candidates?.[0];
    if (cand?.finishReason) motivoFim = cand.finishReason;
    if (cand?.groundingMetadata) fundamentacao = cand.groundingMetadata;
    for (const parte of cand?.content?.parts || []) {
      if (parte.text && !parte.thought) emitir(parte.text);
    }
  });
  if (motivoFim === 'MAX_TOKENS') emitir('\n\n_(Resposta interrompida por limite de tamanho. Peça para continuar.)_');

  return fundamentacao ? { web: linksDaWeb(fundamentacao) } : {};
}

/**
 * Links consultados na busca do Google, sem alteração, com o domínio e o selo oficial/secundária.
 * Na Gemini o link é um redirecionamento do Google e o título traz o domínio do site.
 * As sugestões de pesquisa (HTML do Google) precisam ser mostradas junto da resposta (termos da Gemini).
 */
export function linksDaWeb(fundamentacao) {
  const vistos = new Set();
  const links = [];
  for (const g of fundamentacao.groundingChunks || []) {
    const url = g.web?.uri;
    if (!url || vistos.has(url)) continue;
    vistos.add(url);
    const titulo = g.web.title || '';
    const dominio = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(titulo.trim()) ? titulo.trim().toLowerCase() : dominioDe(url);
    links.push({ titulo: titulo || dominio, url, dominio, oficial: ehFonteOficial(dominio) });
  }
  return { links, sugestoesPesquisa: fundamentacao.searchEntryPoint?.renderedContent || null };
}

function dominioDe(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// ---------- Leitura de Server-Sent Events ----------

async function lerSSE(stream, aoReceberDado) {
  const leitor = stream.getReader();
  const decodificador = new TextDecoder();
  let buffer = '';
  const processarLinha = (linha) => {
    linha = linha.trim();
    if (!linha.startsWith('data:')) return;
    const dado = linha.slice(5).trim();
    if (!dado) return;
    try {
      aoReceberDado(dado);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err; // linha JSON quebrada: ignora
    }
  };
  for (;;) {
    const { value, done } = await leitor.read();
    if (done) break;
    buffer += decodificador.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      processarLinha(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  }
  processarLinha(buffer + decodificador.decode());
}
