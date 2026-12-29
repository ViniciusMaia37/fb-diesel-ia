// Busca híbrida no banco (dono: Felipe) — etapa 4c
// Gera o embedding da pergunta (mesmo modelo da indexação) e chama a função SQL pl_buscar_trechos,
// que combina a busca por significado (vetor) com a busca por palavras (texto em português).
import { gerarEmbeddings } from './indexacao.js';
import { buscarNoBanco } from './armazenamento.js';
import { ErroHttp } from '../comum/erros.js';

/**
 * @returns {Promise<Array<{documentoId, documentoTitulo, secao, categoria, fonte, url, verificadoEm, texto, relevancia}>>}
 */
export async function buscarTrechosNoBanco(env, pergunta, { limite = 6, token } = {}) {
  const texto = String(pergunta || '').trim();
  if (!texto) return [];
  if (!token) throw new ErroHttp(401, 'Faça login para continuar.');
  let embedding = null;
  try {
    [embedding] = await gerarEmbeddings(env, [texto]);
  } catch (erro) {
    console.warn('[IA] usando busca por texto após falha no embedding:', erro?.message ?? erro);
  }
  const linhas = await buscarNoBanco(env, token, embedding, texto, limite);
  return linhas.map((l) => ({
    documentoId: l.documento_id,
    documentoTitulo: l.documento_titulo,
    secao: l.secao,
    categoria: l.categoria ?? null,
    fonte: l.fonte ?? null,
    url: l.url ?? null,
    verificadoEm: l.verificado_em ?? null,
    texto: l.texto,
    relevancia: Number(l.relevancia),
  }));
}
