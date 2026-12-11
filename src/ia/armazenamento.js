// Acesso ao banco da IA no Supabase (dono: Felipe)
// Usa a service role, que só existe no Worker. Tabela e funções em
// supabase/migrations/20261204120000_ia_trechos_e_busca.sql (etapa 4a).
import { createClient } from '@supabase/supabase-js';

const clientes = new WeakMap();

/** O banco da IA está configurado neste ambiente? */
export function bancoConfigurado(env) {
  return Boolean(env?.SUPABASE_URL && env?.SUPABASE_SERVICE_ROLE_KEY);
}

function cliente(env) {
  let c = clientes.get(env);
  if (!c) {
    c = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    clientes.set(env, c);
  }
  return c;
}

function falhou(acao, error) {
  const err = new Error(`Falha ao ${acao}: ${error.message || error}`);
  err.cause = error;
  return err;
}

/**
 * Troca todos os trechos do documento numa única transação.
 * @param {Array<{ordem, documento_titulo, secao, categoria, fonte, url, verificado_em, texto, embedding}>} linhas
 * @returns {Promise<number>} quantidade gravada
 */
export async function substituirTrechos(env, documentoId, linhas) {
  const { data, error } = await cliente(env).rpc('pl_substituir_trechos', {
    p_documento_id: documentoId,
    p_trechos: linhas,
  });
  if (error) throw falhou('gravar os trechos', error);
  return data;
}

/** Apaga os trechos do documento. Não falha se ele não tiver trechos. */
export async function removerTrechos(env, documentoId) {
  const { error } = await cliente(env).from('pl_document_chunks').delete().eq('documento_id', documentoId);
  if (error) throw falhou('apagar os trechos', error);
}

/** Busca híbrida (função SQL pl_buscar_trechos). Devolve as linhas ordenadas por relevância. */
export async function buscarNoBanco(env, embedding, texto, limite) {
  const { data, error } = await cliente(env).rpc('pl_buscar_trechos', {
    p_embedding: embedding,
    p_texto: texto,
    p_limite: limite,
  });
  if (error) throw falhou('buscar os trechos', error);
  return data || [];
}

/** Devolve os ids reais dos documentos esperados na avaliação. */
export async function listarIdsDosDocumentos(env, slugs) {
  const { data, error } = await cliente(env).from('pl_documents').select('id,slug').in('slug', slugs);
  if (error) throw falhou('ler os ids dos documentos', error);
  return new Map((data || []).map(({ id, slug }) => [String(id), slug]));
}
