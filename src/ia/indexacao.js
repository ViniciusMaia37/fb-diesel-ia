// Indexação da base de conhecimento (dono: Felipe) — etapa 4b
// Divide o documento em trechos, gera os embeddings com Workers AI (@cf/baai/bge-m3)
// e grava em document_chunks pelo Supabase.
import { splitIntoChunks } from '../knowledge.js';
import { substituirTrechos } from './armazenamento.js';

export const MODELO_EMBEDDING = '@cf/baai/bge-m3';
export const DIMENSOES = 1024;
export const MAX_CARACTERES_TRECHO = 1500; // trechos menores deixam a busca mais precisa
const TAMANHO_LOTE = 20; // textos por chamada de embedding

/** Quebra um texto longo em partes de até `max` caracteres, preferindo parágrafos e depois frases. */
function quebrar(texto, max) {
  if (texto.length <= max) return [texto];
  const partes = [];
  let atual = '';
  const adicionar = (pedaco, separador) => {
    if (!atual) atual = pedaco;
    else if (atual.length + separador.length + pedaco.length <= max) atual += separador + pedaco;
    else {
      partes.push(atual);
      atual = pedaco;
    }
  };
  for (const paragrafo of texto.split(/\n\s*\n/)) {
    if (paragrafo.length <= max) {
      adicionar(paragrafo, '\n\n');
      continue;
    }
    // Parágrafo enorme: quebra por frases e, em último caso, corta no limite
    for (const frase of paragrafo.split(/(?<=[.;:!?])\s+/)) {
      for (let i = 0; i < frase.length; i += max) adicionar(frase.slice(i, i + max), ' ');
    }
  }
  if (atual) partes.push(atual);
  return partes.map((p) => p.trim()).filter(Boolean);
}

/**
 * Divide o Documento (contrato) em trechos pelos títulos #, ## e ###, com no máximo
 * MAX_CARACTERES_TRECHO caracteres cada.
 * @returns {Array<{ ordem: number, secao: string, texto: string }>}
 */
export function dividirEmTrechos(documento) {
  const secoes = splitIntoChunks({ id: documento.id, title: documento.titulo, content: documento.conteudo || '' });
  const trechos = [];
  for (const s of secoes) {
    for (const texto of quebrar(s.text, MAX_CARACTERES_TRECHO)) {
      trechos.push({ ordem: trechos.length, secao: s.heading, texto });
    }
  }
  return trechos;
}

/** Texto usado no embedding: título e seção dão contexto ao trecho. */
export function textoParaEmbedding(documento, trecho) {
  return `${documento.titulo} — ${trecho.secao}\n\n${trecho.texto}`;
}

/** Gera os embeddings (1024 números cada) com Workers AI, em lotes. */
export async function gerarEmbeddings(env, textos) {
  if (!env?.AI) throw new Error('Workers AI não configurado (binding AI).');
  const vetores = [];
  for (let i = 0; i < textos.length; i += TAMANHO_LOTE) {
    const lote = textos.slice(i, i + TAMANHO_LOTE);
    const resposta = await env.AI.run(MODELO_EMBEDDING, { text: lote });
    const dados = resposta?.data;
    if (!Array.isArray(dados) || dados.length !== lote.length) {
      throw new Error(`Embeddings inesperados: esperava ${lote.length}, veio ${Array.isArray(dados) ? dados.length : 'nada'}.`);
    }
    for (const v of dados) {
      if (!Array.isArray(v) || v.length !== DIMENSOES) {
        throw new Error(`Embedding com ${v?.length} dimensões; esperava ${DIMENSOES}.`);
      }
      vetores.push(v);
    }
  }
  return vetores;
}

/** Indexa um documento no banco, substituindo os trechos anteriores. */
export async function indexarNoBanco(env, documento) {
  const trechos = dividirEmTrechos(documento);
  const vetores = await gerarEmbeddings(env, trechos.map((t) => textoParaEmbedding(documento, t)));
  const linhas = trechos.map((t, i) => ({
    ordem: t.ordem,
    documento_titulo: documento.titulo,
    secao: t.secao,
    categoria: documento.categoria ?? null,
    fonte: documento.fonte ?? null,
    url: documento.url ?? null,
    verificado_em: documento.verificadoEm || null,
    texto: t.texto,
    embedding: vetores[i],
  }));
  await substituirTrechos(env, documento.id, linhas);
  return { trechos: linhas.length };
}
