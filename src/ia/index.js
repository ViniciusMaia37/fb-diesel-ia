// Módulo de IA embarcada (dono: Felipe) — contrato em docs/contratos.md
//
// VERSÃO PROVISÓRIA (stub). Será substituída nas etapas 4a, 4b e 4c por:
//   embeddings @cf/baai/bge-m3 + pgvector (função SQL buscar_trechos) + Workers AI em streaming.
// Enquanto isso: guarda os trechos em memória (presos ao objeto `env`), busca por BM25
// (src/knowledge.js) e responde sempre com o plano B, mostrando os trechos (src/ai.js).
import { splitIntoChunks, buildIndex, search } from '../knowledge.js';
import { offlineAnswer } from '../ai.js';
import { ErroHttp } from '../comum/erros.js';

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
  const m = memoria(env);
  const doc = paraKnowledge(documento);
  m.documentos.set(doc.id, doc); // substitui os trechos anteriores do mesmo documento
  m.indice = null;
  return { trechos: splitIntoChunks(doc).length };
}

/** Remove todos os trechos do documento; ele deixa de aparecer na busca. */
export async function removerDocumento(env, documentoId) {
  const m = memoria(env);
  if (m.documentos.delete(documentoId)) m.indice = null;
}

/**
 * Busca os trechos mais relevantes para a pergunta.
 * @returns {Promise<Array<{documentoId, documentoTitulo, secao, categoria, fonte, url, verificadoEm, texto, relevancia}>>}
 */
export async function buscarTrechos(env, pergunta, { limite = 6 } = {}) {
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

/**
 * Gera a resposta. O stub sempre usa o plano B (trechos da base), como quando a IA está sem cota.
 * @returns {Promise<{ texto: string, origem: 'ia'|'trechos' }>}
 */
export async function gerarResposta(env, historico, trechos, aoReceberTexto = () => {}) {
  const chunks = trechos.map((t) => ({ docTitle: t.documentoTitulo, heading: t.secao, text: t.texto }));
  const texto = offlineAnswer(chunks, 'off');
  aoReceberTexto(texto);
  return { texto, origem: 'trechos' };
}
