// Resposta da IA em streaming (dono: Felipe) — etapa 4c
//
// Provedores (variável IA_PROVEDOR):
//   - "workers-ai" (padrão): IA gratuita do Cloudflare (binding env.AI, modelo env.AI_MODEL).
//   - "gemini": Google Gemini pela API REST (segredo GEMINI_API_KEY).
//     A busca opcional depende do modelo e do plano da API.
// Sem IA (AI_MODE = "off", sem chave ou cota esgotada) responde com os trechos da base (plano B).
import { offlineAnswer, streamWorkersAI } from '../ai.js';
import { montarInstrucoes, recortarHistorico } from './prompt.js';
import { lerSSE } from './sse.js';

const MODELO_WORKERS_AI = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MODELO_GEMINI = 'gemini-3.5-flash-lite';
const URL_GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_TOKENS = 1200;

// Domínios considerados fonte oficial pelo contrato.
const SUFIXOS_OFICIAIS = ['.gov.br', '.leg.br', '.jus.br', '.mp.br'];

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
async function planoB(trechos, motivo, aoReceberTexto) {
  const chunks = trechos.map((t) => ({ docTitle: t.documentoTitulo, heading: t.secao, text: t.texto }));
  const texto = offlineAnswer(chunks, motivo);
  await aoReceberTexto(texto);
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
  let falhouAoEnviar = false;
  const emitir = async (pedaco) => {
    if (!pedaco) return;
    try {
      await aoReceberTexto(pedaco);
    } catch (erro) {
      falhouAoEnviar = true;
      throw erro;
    }
    texto += pedaco;
  };

  let extra;
  try {
    extra = provedor === 'gemini'
      ? await respostaGemini(env, historico, trechos, emitir)
      : await respostaWorkersAI(env, historico, trechos, emitir);
  } catch (err) {
    if (falhouAoEnviar) throw err;
    console.error('[IA] erro ao gerar resposta:', err?.status || '', err?.message || err);
    if (!texto.trim()) {
      const semCota = Number(err?.status) === 429 || err?.status === 'RESOURCE_EXHAUSTED' || /quota/i.test(err?.message || '');
      return planoB(trechos, semCota ? 'quota' : 'unavailable', aoReceberTexto);
    }
    await emitir('\n\n_(A resposta foi interrompida. Tente novamente em instantes.)_');
    return { texto, origem: 'ia' };
  }
  if (!texto.trim()) return planoB(trechos, 'unavailable', aoReceberTexto);
  return { texto, origem: 'ia', ...extra };
}

// ---------- Workers AI (Cloudflare) ----------

async function respostaWorkersAI(env, historico, trechos, emitir) {
  const mensagens = [
    { role: 'system', content: montarInstrucoes(trechos, { buscaWeb: false }) },
    ...recortarHistorico(historico).map((m) => ({ role: m.papel, content: m.conteudo })),
  ];
  await streamWorkersAI(env, mensagens, emitir, env.AI_MODEL || MODELO_WORKERS_AI);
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
    generationConfig: { maxOutputTokens: MAX_TOKENS },
  };
  if (buscaWeb) corpo.tools = [{ googleSearch: {} }];

  const modelo = env.GEMINI_MODEL || MODELO_GEMINI;
  const resp = await fetch(`${env.GEMINI_BASE_URL || URL_GEMINI}/models/${modelo}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(60_000),
  });
  if (!resp.ok || !resp.body) {
    const err = new Error(`Gemini respondeu ${resp.status}`);
    err.status = resp.status;
    throw err;
  }

  let fundamentacao = null;
  let motivoFim = null;
  let enviouTexto = false;
  await lerSSE(resp.body, async (evento) => {
    const cand = evento?.candidates?.[0];
    if (cand?.finishReason) motivoFim = cand.finishReason;
    if (cand?.groundingMetadata) fundamentacao = cand.groundingMetadata;
    for (const parte of cand?.content?.parts || []) {
      if (typeof parte.text === 'string' && !parte.thought) {
        enviouTexto ||= /\S/.test(parte.text);
        await emitir(parte.text);
      }
    }
  });
  if (motivoFim === 'MAX_TOKENS' && enviouTexto) {
    await emitir('\n\n_(Resposta interrompida por limite de tamanho. Peça para continuar.)_');
  } else if (motivoFim && motivoFim !== 'STOP') {
    throw new Error(`Gemini encerrou a resposta: ${motivoFim}`);
  }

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
