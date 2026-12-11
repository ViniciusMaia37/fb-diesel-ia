// Módulo de IA embarcada (dono: Felipe) — contrato em docs/contratos.md
//
// Indexação: com o Supabase configurado (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) e a Workers AI,
// grava os trechos com embeddings em pl_document_chunks (src/ia/indexacao.js, etapa 4b).
// Sem isso (testes e ambiente local), guarda os trechos em memória, presos ao objeto `env`.
// Busca: com o banco configurado, busca híbrida (vetor + texto) pela função pl_buscar_trechos (src/ia/busca.js);
// sem banco, busca em memória por BM25.
// A resposta (etapa 4c) é a versão real: src/ia/resposta.js (Workers AI ou Gemini, com plano B).
import { splitIntoChunks, buildIndex, search } from '../knowledge.js';
import { ErroHttp } from '../comum/erros.js';
import { bancoConfigurado, removerTrechos } from './armazenamento.js';
import { indexarNoBanco } from './indexacao.js';
import { buscarTrechosNoBanco } from './busca.js';

export { gerarResposta } from './resposta.js';

const indices = new WeakMap();

function memoria(env) {
  let m = indices.get(env);
  if (!m) {
    m = { documentos: new Map(), indice: null };
    indices.set(env, m);
  }
  return m;
}

// Converte o Documento do contrato para o formato usado por src/knowledge.js
function paraKnowledge(doc) {
  return {
    id: doc.id,
    title: doc.titulo,
    category: doc.categoria,
    source: doc.fonte ?? null,
    url: doc.url ?? null,
    verified_at: doc.verificadoEm ?? null,
    content: doc.conteudo,
  };
}

/**
 * Divide o documento em trechos e os indexa.
 * @returns {Promise<{ trechos: number }>}
 */
export async function indexarDocumento(env, documento) {
  if (documento?.id === undefined || documento?.id === null) {
    throw new ErroHttp(400, 'Documento sem id não pode ser indexado.');
  }
  if (typeof documento.conteudo !== 'string' || !documento.conteudo.trim()) {
    throw new ErroHttp(400, 'Documento sem conteúdo não pode ser indexado.');
  }
  const noBanco = bancoConfigurado(env) && env.AI ? await indexarNoBanco(env, documento) : null;

  // Mantém a busca em memória disponível durante a transição para o banco.
  const m = memoria(env);
  const doc = paraKnowledge(documento);
  m.documentos.set(doc.id, doc); // substitui os trechos anteriores do mesmo documento
  m.indice = null;
  return noBanco ?? { trechos: splitIntoChunks(doc).length };
}

/**
 * Reindexa todos os documentos (comando "reindexar tudo"), um por vez.
 * @param {Array} documentos Documentos completos (com `conteudo`)
 * @param {(progresso: { feitos: number, total: number, titulo: string }) => void} [aoProgredir]
 * @returns {Promise<{ documentos: number, trechos: number, falhas: Array<{ id, titulo, erro }> }>}
 */
export async function reindexarTudo(env, documentos, aoProgredir = () => {}) {
  let trechos = 0;
  const falhas = [];
  for (const [i, doc] of documentos.entries()) {
    try {
      trechos += (await indexarDocumento(env, doc)).trechos;
    } catch (err) {
      falhas.push({ id: doc?.id ?? null, titulo: doc?.titulo ?? null, erro: err.message });
    }
    try {
      await aoProgredir({ feitos: i + 1, total: documentos.length, titulo: doc?.titulo ?? '' });
    } catch (err) {
      console.warn('[IA] falha ao informar progresso da indexação:', err?.message ?? err);
    }
  }
  return { documentos: documentos.length - falhas.length, trechos, falhas };
}

/** Remove todos os trechos do documento; ele deixa de aparecer na busca. */
export async function removerDocumento(env, documentoId) {
  if (bancoConfigurado(env) && env.AI) await removerTrechos(env, documentoId);
  const m = indices.get(env);
  if (m?.documentos.delete(documentoId)) m.indice = null;
}

/**
 * Busca os trechos mais relevantes para a pergunta.
 * @returns {Promise<Array<{documentoId, documentoTitulo, secao, categoria, fonte, url, verificadoEm, texto, relevancia}>>}
 */
export async function buscarTrechos(env, pergunta, { limite = 6 } = {}) {
  if (bancoConfigurado(env) && env.AI) return buscarTrechosNoBanco(env, pergunta, { limite });
  const m = memoria(env);
  if (!m.indice) m.indice = buildIndex([...m.documentos.values()]);
  return search(m.indice, String(pergunta || ''), limite).map((c) => ({
    documentoId: c.docId,
    documentoTitulo: c.docTitle,
    secao: c.heading,
    categoria: c.category,
    fonte: c.source ?? null,
    url: c.url ?? null,
    verificadoEm: c.verifiedAt ?? null,
    texto: c.text,
    relevancia: c.score,
  }));
}
